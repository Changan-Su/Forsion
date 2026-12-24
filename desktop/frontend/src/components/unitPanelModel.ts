/**
 * 账号面板「Unit」段的纯逻辑:走哪条路(pickUnitRoute + 记住的通路)、分组与折叠(unitPanelModel)。
 * 面板里一台设备只占一行,行的状态(在线 / 离线、灰字写的通路)**只**从 pickUnitRoute 的返回推导 ——
 * 别另看 `u.online`,否则通路规则一改,灰字和点下去走的路就对不上。
 * 设置 › 设备照旧按通路拆行,不走这里。
 */
import type { UnitInfo } from '../types'
import { sharedLabel, type SharedUnit } from '../../../shared/sharedUnits'
import type { LocalUnitRow, LocalUnitsSnapshot } from '../../../shared/localUnits'
import { cloudUnitUrl, deviceUnitInfo, isPublicRow, pickLabel, type DirectoryBlocked, type DirectoryRow, type DirectorySourceName } from '../../../shared/unitDirectory'
import type { CloudUnitPhase, CloudUnitStatus } from './cloudUnit'
import { pluginDependencyIndex } from '../../../../tangu-agent/src/contracts/pluginAliases'

export type UnitVia = 'lan' | 'p2p' | 'tunnel'

/** 选路要看的本端条件。 */
export interface UnitRouteEnv {
  /** 这台设备的直连地址此刻探得通,且应答的就是这一行(lanProbeMatches;分不出配没配对)。 */
  lanOk: boolean
  /** 本端有 P2P 打洞的桥。 */
  p2p: boolean
  /** 用户上一次在 设置 › 设备 里给这台明确选过、并且加载成功的通路(readRememberedVia);没选过 / 读坏 = null。 */
  remembered?: UnitVia | null
}

/** LAN 探针回包(window.tangu.unitsProbeLan;null = 没探通 / 不是 Unit)。 */
export interface LanProbeMeta { instanceId: string; name: string; unitId?: string | null; self?: boolean }

/**
 * 直连地址上应答的,是不是名册里的这一行(rowId)。设备直连地址 = 局域网 IP + 固定端口,同一台电脑以前登记过的旧记录
 * 地址全都一样:只看「通不通」,本机正在跑的那份一应答,每条旧记录都会被画成「在线 · 直连」,点下去连到的也是正在跑的那台。
 * - 没探通 → false。
 * - 对方报了名册 id → 等于这一行的 id 才算(以名册 id 为准,不看 self:安装实例 id 万一撞了也不误伤对得上的那行)。
 * - 没报 id,但应答的是本机自己(self)→ false:直连自己没有意义,名册里哪一行都不是它要找的那台。
 * - 没报(旧版本 Forsion 的 /unit/meta 没有这个字段;新版此刻不知道自己是哪一行也不报)→ 不知道:保持旧行为,探通就算。
 *   代价:指向旧版本那份 Forsion 的旧记录,在它升级之前仍会显示可直连。
 */
export function lanProbeMatches(meta: LanProbeMeta | null | undefined, rowId: string): boolean {
  if (!meta) return false
  if (typeof meta.unitId === 'string' && meta.unitId) return meta.unitId === rowId
  if (meta.self) return false
  return true
}

/** 选路结果;downgraded = 记住的是直连,这次探针不通,改走中转(调用方出声说一句)。 */
export interface UnitRoutePick { via: UnitVia; downgraded?: true }

/**
 * 点这一行会走哪条路;null = 现在一条都走不通(离线)。
 * 1. 记住的通路优先:直连要这次探得通,否则在线就改走中转(downgraded);P2P 要云端在线且本端有桥(打洞失败由 runUnitRoute 出声回落中转)。
 * 2. 没选过 → 云端在线就走中转;不因为探通就自动改走直连(没配对过会落到对方的配对页,中转也不许被顶掉)。
 * 3. 例外:云端不在线、但直连探得通 → 走直连(中转这条路走不了),不算离线。两条都不通才离线。
 */
export function pickUnitRoute(u: Pick<UnitInfo, 'online' | 'lanUrl'>, env: UnitRouteEnv): UnitRoutePick | null {
  const lan = !!u.lanUrl && env.lanOk
  if (env.remembered === 'lan') {
    if (lan) return { via: 'lan' }
    return u.online ? { via: 'tunnel', downgraded: true } : null
  }
  if (env.remembered === 'p2p' && u.online && env.p2p) return { via: 'p2p' }
  if (u.online) return { via: 'tunnel' }
  if (lan) return { via: 'lan' }
  return null
}

const VIAS: readonly UnitVia[] = ['lan', 'p2p', 'tunnel']
const viaKey = (unitId: string): string => `forsion_unit_via:${unitId}`
type KV = Pick<Storage, 'getItem' | 'setItem'>
const local = (): KV | null => { try { return window.localStorage } catch { return null } }

/** 读记住的通路。读失败、值不认识 = 没选过(null);**不据此写回**。 */
export function readRememberedVia(unitId: string, store: KV | null = local()): UnitVia | null {
  try {
    const v = store?.getItem(viaKey(unitId))
    return v && (VIAS as readonly string[]).includes(v) ? (v as UnitVia) : null
  } catch { return null }
}

/** 记下用户明确选过、并且加载成功的通路(只在 设置 › 设备 的通路行点进去、远程面加载完成时调)。 */
export function rememberVia(unitId: string, via: UnitVia, store: KV | null = local()): void {
  if (!unitId || !VIAS.includes(via)) return
  try { store?.setItem(viaKey(unitId), via) } catch { /* 存不下:下次照「没选过」走 */ }
}

export type UnitPanelRow =
  | { kind: 'unit'; key: string; unit: UnitInfo; via: UnitVia | null; downgraded?: boolean; current: boolean }
  /** 手输地址连着的那个目标(没有名册条目;只在正看着它时出现)。 */
  | { kind: 'addr'; key: string; name: string; current: true }

/** 别人共享给当前账号的 Unit 那一行。clickable = 点得动:能进(frame),或能打开它指的那个插件的主 Space。 */
export interface SharedPanelRow {
  kind: 'shared'
  key: string
  unit: SharedUnit
  /** 行尾灰字(按界面语言取好的)。 */
  role: string
  /** frame = 点了整窗切到这台;space = 点了打开那个插件的主 Space(spaceId);null = 点不动。 */
  action:
    | { kind: 'device'; unit: UnitInfo; via: UnitVia; downgraded?: boolean }
    | { kind: 'workspace'; url: string } | { kind: 'frame' } | { kind: 'space'; spaceId: string } | null
  sleeping: boolean
  current: boolean
  /** 目录给的限制说明(冻结 / 过期 / 只读…);有 action 时照样能点,只多一句灰字。 */
  blocked: DirectoryBlocked | null
  /** 状态读不到:不写状态字、不画灰。 */
  statusUnknown: boolean
}

/**
 * 公共 Unit 那一行(目录里的公共类)。action 按目录给的 enter 顺序挑第一个桌面能用的:
 * device(自己开的公共 Unit,走设备通路,同「我的设备」的选路)、workspace / entry(系统浏览器)、space(本机插件的主 Space)。
 */
export interface PublicPanelRow {
  kind: 'public'
  key: string
  row: DirectoryRow
  name: string
  /** 灰字:地点(有就写)。 */
  place: string
  action:
    | { kind: 'device'; unit: UnitInfo; via: UnitVia; downgraded?: boolean }
    | { kind: 'workspace'; url: string }
    | { kind: 'entry'; url: string }
    | { kind: 'space'; spaceId: string }
    | null
  sleeping: boolean
  offline: boolean
  blocked: DirectoryBlocked | null
  current: boolean
}

/**
 * 自己的云端 Unit 那一行(至多一行)。row null = 可以开通、还没开。
 * action:enter = 整窗进去(睡着、连不上也给点,进的时候云端去叫醒);open / resume = 开通 / 恢复;null = 点不动(正忙着,或停用了)。
 */
export interface CloudUnitPanelRow {
  kind: 'cloud'
  row: DirectoryRow | null
  action: 'enter' | 'open' | 'resume' | null
  webUrl?: string
  phase: CloudUnitPhase | null
  state: 'online' | 'asleep' | 'offline' | 'paused' | 'closed' | null
  canPause: boolean
  current: boolean
}

export const cloudTargetKey = (unitId: string): string => `${unitId}:cloud`

export function cloudUnitPanelRow(i: {
  row: DirectoryRow | null
  /** 目录说这个账号可以有(personal 来源 ok)。 */
  offered: boolean
  status: CloudUnitStatus | null
  phase: CloudUnitPhase | null
  /** 本端有云端请求的桥:没有就只能进,不能开通 / 暂停 / 恢复。 */
  controls: boolean
  viewingKey: string | null
}): CloudUnitPanelRow | null {
  const { row, phase, controls } = i
  if (!row) {
    if (!i.offered || !controls) return null
    const opening = phase === 'opening' || i.status?.state === 'opening'
    // 问到了「可以用、没开过」才画;没问到 = 不知道,先不画
    if (!opening && !(i.status?.eligible && i.status.state === 'none')) return null
    return { kind: 'cloud', row: null, action: opening ? null : 'open', phase: opening ? 'opening' : null, state: null, canPause: false, current: false }
  }
  const webUrl = cloudUnitUrl(row)
  const state = row.blocked ? 'closed' : row.paused ? 'paused' : row.status === 'unknown' ? null : row.status
  return {
    kind: 'cloud', row, phase, state,
    action: phase ? null : webUrl ? 'enter' : row.paused && !row.blocked && controls ? 'resume' : null,
    ...(webUrl ? { webUrl } : {}),
    canPause: controls && !phase && !row.blocked && !row.paused,
    current: i.viewingKey === cloudTargetKey(row.id),
  }
}

/** 一组共享过来的 Unit(按 shared.group.id 分,组标题按界面语言)。 */
export interface SharedPanelGroup { id: string; title: string; rows: SharedPanelRow[] }

/**
 * 「这台电脑」组里的一个文件夹 Unit(本机多 Unit,shared/localUnits.ts)。
 * self = 这一行就是当前这个进程;checked = 打勾(是自己、且没在看别的设备);
 * usable = 文件夹在、标记对得上(running / stopped):能打开、能改名、能放到桌面;missing / mismatch 只能「从列表移除」。
 */
export interface LocalFolderPanelRow {
  kind: 'local'
  key: string
  unit: LocalUnitRow
  self: boolean
  checked: boolean
  usable: boolean
}

/** 「这台电脑」组(默认那一行 + 文件夹 Unit)。没有本机多 Unit 的宿主:inFolder false、rows 空、unreadable false。 */
export interface LocalPanelGroup {
  /** 当前进程是文件夹 Unit:默认那一行不打勾,点它 = 叫出默认那台(open('default'))。 */
  inFolder: boolean
  rows: LocalFolderPanelRow[]
  /** 组织的 Unit(也在 rows 里)。有它、且这一份是「个人」或某个组织的 → 面板最上面画「个人」和组织,点了原地切换。 */
  orgs: LocalFolderPanelRow[]
  /** 名册读不出(或这次 list 失败):组里写一行「读不出」,不给「添加」以外的写操作。 */
  unreadable: boolean
}

export interface UnitPanelModel {
  /** 「这台电脑」(默认那一行)打勾:没在看别的设备、且当前进程就是默认那台。 */
  localCurrent: boolean
  /** 「这台电脑」组里默认那一行之后的文件夹 Unit。 */
  local: LocalPanelGroup
  /** 「我的设备」外面那几行:能走通的 + 正在看的那台(掉线了也不折),名册顺序。 */
  rows: UnitPanelRow[]
  /** 折进「离线 N 台」的。 */
  offline: UnitPanelRow[]
  /** 「我的设备」之后:共享过来的 Unit,按组排(组按名册里第一次出现的顺序);不折进「离线」。 */
  shared: SharedPanelGroup[]
  /** 「各组织」之后:公共 Unit(目录顺序)。 */
  public: PublicPanelRow[]
  /** 这几个来源这次没读到,画的是上次的行:组标题旁写「可能不是最新」。 */
  stale: Partial<Record<DirectorySourceName, true>>
}

/** 共享过来的 Unit 的远程面目标 key。 */
export const sharedTargetKey = (unitId: string): string => `${unitId}:shared`
export const isSharedTargetKey = (key: string | null | undefined): boolean => !!key && key.endsWith(':shared') && !key.startsWith('addr:')

/**
 * 按插件的 manifest id 找它的主 Space:先认运行身份等于它的插件,再认改名身份(商店装的 `market-<UUID>`,
 * manifest id 记在 packageId;同一个 manifest id 只对上一个时才认)。找到后取它注册的第一个 Space(Space 列表的顺序)。
 * 插件没装 / 停用了(停用的插件的 Space 不注册)/ 没注册 Space → null。
 */
export function resolvePluginSpace(
  manifestId: string,
  plugins: ReadonlyArray<{ id: string; packageId?: string }>,
  spaceIds: readonly string[],
  ownerOf: (spaceId: string) => string | undefined,
): string | null {
  const p = pluginDependencyIndex(plugins).get(manifestId)
  if (!p) return null
  return spaceIds.find((sid) => ownerOf(sid) === p.id) ?? null
}

/** 远程面目标 key = `<设备 id>:<lan|p2p|tunnel|shared>` 或 `addr:<url>`;取出设备 id(addr 回 null)。 */
export function remoteUnitId(key: string | null | undefined): string | null {
  if (!key || key.startsWith('addr:')) return null
  const at = key.lastIndexOf(':')
  return at > 0 ? key.slice(0, at) : null
}

/**
 * 「这台电脑」组的文件夹 Unit 行。snapshot null = 还没读到(或宿主没有本机多 Unit);failed = 这次 list 失败。
 * - 读不出(registry unreadable 或 failed):不列名册行,但当前进程若是文件夹 Unit,仍画它自己那一行(读不出名册 ≠ 不知道自己在哪)。
 * - 名册里认不出自己(registry ok 却没有 current 的行):按 self 补上自己那一行,免得面板里找不到「我在哪」。
 * - 只在没在看别的设备时给自己那一行打勾。
 */
export function localPanelGroup(snapshot: LocalUnitsSnapshot | null | undefined, failed: boolean, viewing: boolean): LocalPanelGroup {
  const self = snapshot?.self
  const selfId = self?.kind === 'folder' ? self.id : null
  const unreadable = failed || snapshot?.registry === 'unreadable'
  const units = unreadable ? [] : snapshot?.units ?? []
  const list: LocalUnitRow[] = [...units]
  if (self?.kind === 'folder' && !list.some((u) => u.current || u.id === self.id)) {
    list.unshift({ id: self.id, name: self.name, icon: self.icon, path: self.path, displayPath: self.displayPath, state: 'running', current: true })
  }
  const rows = list.map((u): LocalFolderPanelRow => {
    const isSelf = u.current || u.id === selfId
    return {
      kind: 'local', key: `local:${u.id}`, unit: u, self: isSelf,
      checked: isSelf && !viewing,
      // 能不能用只看文件夹状态:自己那一行要是名册报找不到 / 对不上,照实画成不能用(self 只管打勾和不给移除)
      usable: u.state === 'running' || u.state === 'stopped',
    }
  })
  // 普通文件夹 Unit 里不能原地切:组织的那几行照旧混在 rows 里,点了在自己的窗口打开
  const canSwitch = selfId === null || rows.some((r) => r.self && r.unit.org)
  return { inFolder: selfId !== null, rows, orgs: canSwitch ? rows.filter((r) => r.unit.org) : [], unreadable }
}

export function unitPanelModel(input: {
  /** 本机多 Unit 的快照(useLocalUnits);缺省 = 没有本机多 Unit。 */
  local?: { snapshot: LocalUnitsSnapshot | null; failed?: boolean }
  units: UnitInfo[] | null | undefined
  hostUnitId: string | null
  lanOk: Record<string, boolean>
  p2p: boolean
  remote: { active: boolean; key: string | null; name?: string }
  /** 记住的通路(缺省 = 都没选过)。 */
  remembered?: (unitId: string) => UnitVia | null
  /** 共享过来的 Unit(缺省 = 没有)。 */
  shared?: readonly SharedUnit[]
  lang?: 'zh' | 'en'
  /** enter = none 的行:按插件 manifest id 找它的主 Space(resolvePluginSpace);找不到 = null(行点不动)。 */
  pluginSpace?: (manifestId: string) => string | null
  /** 目录里的公共 Unit(缺省 = 没有这一组)。 */
  publicRows?: readonly DirectoryRow[]
  /** 目录里没读到、沿用上次的来源。 */
  stale?: Partial<Record<DirectorySourceName, true>>
}): UnitPanelModel {
  const { units, hostUnitId, lanOk, p2p, remote, remembered } = input
  const viewingKey = remote.active ? remote.key : null
  const viewingShared = isSharedTargetKey(viewingKey)
  const viewingId = remoteUnitId(viewingKey)
  const rows: UnitPanelRow[] = []
  const offline: UnitPanelRow[] = []
  // 本机、手机不列(手机上没有引擎可进)
  for (const u of units ?? []) {
    if (u.id === hostUnitId || u.kind === 'phone') continue
    const pick = pickUnitRoute(u, { lanOk: !!lanOk[u.id], p2p, remembered: remembered?.(u.id) ?? null })
    const via = pick?.via ?? null
    const row: UnitPanelRow = { kind: 'unit', key: u.id, unit: u, via, ...(pick?.downgraded ? { downgraded: true } : {}), current: !viewingShared && u.id === viewingId }
    if (via || row.current) rows.push(row)
    else offline.push(row)
  }
  if (viewingKey?.startsWith('addr:')) rows.push({ kind: 'addr', key: viewingKey, name: remote.name || viewingKey.slice(5), current: true })
  // 共享过来的:自己名下已有的 id / 本机 / 手机不列;按组排,组内名册顺序
  const lang = input.lang ?? 'zh'
  const own = new Set((units ?? []).map((u) => u.id))
  const groups = new Map<string, SharedPanelGroup>()
  for (const u of input.shared ?? []) {
    if (own.has(u.id) || u.id === hostUnitId || u.kind === 'phone') continue
    const s = u.shared
    const spaceId = s.enter === 'none' && s.open ? input.pluginSpace?.(s.open.plugin) ?? null : null
    // Registered to this account: the device route first (same pick as 我的设备; asleep goes through the relay)
    let device: SharedPanelRow['action'] = null
    if (s.device) {
      const pick = pickUnitRoute(u, { lanOk: !!lanOk[u.id], p2p, remembered: remembered?.(u.id) ?? null })
      const via = pick?.via ?? (u.sleeping ? 'tunnel' : null)
      if (via) device = { kind: 'device', unit: u, via, ...(pick?.downgraded ? { downgraded: true } : {}) }
    }
    const row: SharedPanelRow = {
      kind: 'shared', key: sharedTargetKey(u.id), unit: u, role: sharedLabel(s.roleLabel, lang),
      action: device ?? (s.workspacePath ? { kind: 'workspace', url: s.workspacePath } : s.enter === 'frame' ? { kind: 'frame' } : spaceId ? { kind: 'space', spaceId } : null),
      sleeping: !!u.sleeping,
      current: s.device ? u.id === viewingId : viewingShared && u.id === viewingId,
      blocked: s.blocked ?? null, statusUnknown: !!s.statusUnknown,
    }
    let g = groups.get(s.group.id)
    if (!g) groups.set(s.group.id, (g = { id: s.group.id, title: sharedLabel(s.group.title, lang), rows: [] }))
    g.rows.push(row)
  }
  const listed = new Set([...own, ...(input.shared ?? []).map((u) => u.id)])
  const pub: PublicPanelRow[] = []
  for (const r of input.publicRows ?? []) {
    if (!isPublicRow(r) || listed.has(r.id) || r.id === hostUnitId) continue
    let action: PublicPanelRow['action'] = null
    let current = false
    for (const e of r.enter) {
      if (e.via === 'device') {
        const u = deviceUnitInfo(r)
        if (!viewingShared && u.id === viewingId) current = true
        const pick = pickUnitRoute(u, { lanOk: !!lanOk[u.id], p2p, remembered: remembered?.(u.id) ?? null })
        // 睡着的也能点:走中转,云端去叫醒
        const via = pick?.via ?? (r.status === 'asleep' ? 'tunnel' : null)
        if (via) { action = { kind: 'device', unit: u, via, ...(pick?.downgraded ? { downgraded: true } : {}) }; break }
      } else if (e.via === 'workspace') { action = { kind: 'workspace', url: e.path }; break }
      else if (e.via === 'entry') { action = { kind: 'entry', url: e.url }; break }
      else if (e.via === 'space') {
        const spaceId = input.pluginSpace?.(e.plugin) ?? null
        if (spaceId) { action = { kind: 'space', spaceId }; break }
      }
    }
    pub.push({
      kind: 'public', key: `public:${r.id}`, row: r,
      name: r.names ? pickLabel(r.names, lang) || r.name : r.name,
      place: pickLabel(r.place, lang),
      action, sleeping: r.status === 'asleep', offline: r.status === 'offline',
      blocked: r.blocked ?? null, current,
    })
  }
  const local = localPanelGroup(input.local?.snapshot, !!input.local?.failed, !!viewingKey)
  return { localCurrent: !viewingKey && !local.inFolder, local, rows, offline, shared: [...groups.values()], public: pub, stale: { ...(input.stale ?? {}) } }
}

/** Unit 窗:名册回包 → 这扇窗的状态。list: undefined = 没有名册桥;抛错由调用方折成 'unknown'。 */
export function unitWindowRosterState(list: { status: number; json: { units?: UnitInfo[] } | null } | undefined, id: string): { state: 'signedOut' | 'missing' | 'unknown' | 'noBridge' } | { state: 'found'; unit: UnitInfo; units: UnitInfo[] } {
  if (list === undefined) return { state: 'noBridge' }
  if (list.status === 401) return { state: 'signedOut' }
  const units = list.status === 200 ? list.json?.units : undefined
  if (!Array.isArray(units)) return { state: 'unknown' }
  const unit = units.find((u) => u?.id === id)
  return unit ? { state: 'found', unit, units } : { state: 'missing' }
}
