/**
 * 主窗里的名册缓存(账号面板的 Unit 段用):面板打开先画上一次的,同时后台刷新。
 * - 读失败 ≠ 空:unitsList 抛错或非 200/401 时保留旧名册(自己名下的和共享过来的都留);401 = 没登录 → null。
 * - 换账号 / 登出(onAuthChanged)立刻清空,免得画出上一个账号的设备。
 * - LAN 探针结果同样缓存;刷新时不先清空(否则行会在「在线 / 离线」两组之间跳),每台探完逐个覆盖。
 *   探通还要核身份(lanProbeMatches):同一台电脑的旧登记直连地址都一样,应答的不是这一行就不算。
 * - 共享过来的 Unit(别人共享给当前账号的):名册带 `{ shared: true }` 要;回包没有 `shared`(旧版云端 / Extend)= 没有这一组,
 *   `shared` 形状不对 = 不知道(沿用旧的)。正看着的那台从共享列表里没了、或不能进了 → 退回这台电脑并说一句(onSharedRevoked)。
 * - 数据经 shared/unitDirectory.ts 的 readUnitDirectory:先读新的目录接口(unitsDirectory),只在桥不在 / 404 / 回包不是 v1 时退回 unitsList;
 *   按来源合并(mergeDirectory):某来源这次没读到就留上次的行并标 stale(组标题旁「可能不是最新」)。只放内存,登出 / 换号清空。
 *   「被撤了」的回调只在组织来源这次读到(ok)时调。
 * 设置 › 设备在独立浮窗里(另一份 store),它自己拉,不走这里。
 */
import { create } from 'zustand'
import type { UnitInfo } from '../types'
import type { SharedUnit } from '../../../shared/sharedUnits'
import { cloudUnitUrl, deviceUnitInfo, isCloudUnitRow, isDeviceRow, isPublicRow, lanProbeTargets, mergeDirectory, orgSharedUnit, readUnitDirectory, type CachedDirectory, type DirectoryRow } from '../../../shared/unitDirectory'
import { lanProbeMatches } from './unitPanelModel'
import { useCloudUnit } from './cloudUnit'

export interface UnitRosterState {
  /** undefined = 还没拉过;null = 没登录(看不到名册);[] = 名下没有别的设备 / 没有名册桥。 */
  units: UnitInfo[] | null | undefined
  /** 别人共享给当前账号的 Unit(已逐行校验);[] = 没有这一组。 */
  shared: SharedUnit[]
  /** 目录里的公共 Unit;[] = 没有这一组 / 旧接口读不到。 */
  publicRows: DirectoryRow[]
  /** 自己的云端 Unit;null = 没有这一行(没开通、不能用,或还不知道)。 */
  cloudRow: DirectoryRow | null
  /** 按来源合并后的目录(null = 还没读到过)。 */
  directory: CachedDirectory | null
  /** 本机在名册里的 id(列表里滤掉它)。 */
  hostUnitId: string | null
  lanOk: Record<string, boolean>
  refresh: () => Promise<void>
  clear: () => void
}

let seq = 0
let authHooked = false
/** 每次读到可信的共享列表都回调一次(UnitSwitcher 挂:判「正看着的那台还能不能进」)。undefined = 这次不知道,不调。 */
let sharedListener: ((shared: SharedUnit[]) => void) | null = null
export function onSharedRoster(cb: ((shared: SharedUnit[]) => void) | null): void { sharedListener = cb }

/** 自己的云端 Unit 同理,单独一路(它不在共享列表里);enterable = 此刻还有进得去的地址。 */
let cloudListener: ((unitId: string | null, enterable: boolean) => void) | null = null
export function onCloudUnitRoster(cb: ((unitId: string | null, enterable: boolean) => void) | null): void { cloudListener = cb }

/** 正看着的那台(共享过来的)此刻还能不能进:名册里还在、还是 enter = frame。 */
export function sharedStillEnterable(shared: readonly SharedUnit[], unitId: string): boolean {
  return shared.some((u) => u.id === unitId && u.shared.enter === 'frame')
}

export const useUnitRoster = create<UnitRosterState>((set, get) => ({
  units: undefined,
  shared: [],
  publicRows: [],
  cloudRow: null,
  directory: null,
  hostUnitId: null,
  lanOk: {},
  clear: () => { ++seq; useCloudUnit.getState().clear(); set({ units: undefined, shared: [], publicRows: [], cloudRow: null, directory: null, hostUnitId: null, lanOk: {} }) },
  refresh: async () => {
    const t = window.tangu
    if (!authHooked && t?.onAuthChanged) {
      authHooked = true
      t.onAuthChanged(() => get().clear())
    }
    const my = ++seq
    const directory = t?.unitsDirectory ? () => t.unitsDirectory!() : undefined
    const legacyUnits = t?.unitsList ? () => t.unitsList!({ shared: true }) : undefined
    const [res, host] = await Promise.all([
      readUnitDirectory({ directory, legacyUnits }),
      t?.unitHostStatus ? t.unitHostStatus().catch(() => null) : Promise.resolve(null),
    ])
    if (my !== seq) return
    let { units, shared, publicRows, cloudRow, directory: dir } = get()
    let sharedKnown: SharedUnit[] | undefined
    let cloudKnown = false
    if (res.kind === 'none') { units = []; shared = []; publicRows = []; cloudRow = null } // 没有名册桥(没装 Extend):只有本机
    else if (res.kind === 'ok') {
      dir = mergeDirectory(dir, res.directory, { keepHome: res.via === 'legacy' })
      // 设备一律从合并后的目录重算(换了类的 id 不留旧投影);只有设备来源从没读到过、也没有缓存时才保持「还没拉过」
      if (res.directory.sources.devices !== 'unavailable' || dir.stale.devices || units !== undefined) units = dir.rows.filter(isDeviceRow).map(deviceUnitInfo)
      shared = dir.rows.map(orgSharedUnit).filter((u): u is SharedUnit => !!u)
      publicRows = dir.rows.filter(isPublicRow)
      cloudRow = dir.rows.find(isCloudUnitRow) ?? null
      cloudKnown = res.directory.sources.personal !== 'unavailable' && !res.directory.incomplete?.personal
      // 被撤了的判断只认这次真读到、且没有丢行的组织来源;没读到 / 有坏行 / 旧版没这一组 = 不知道,不调
      if (res.directory.sources.orgs === 'ok' && !res.directory.incomplete?.orgs) sharedKnown = shared
    } else if (res.kind === 'signedOut') { units = null; shared = []; publicRows = []; cloudRow = null; dir = null }
    // 其余(5xx / 网络 / 超时):保留旧缓存
    set({ units, shared, publicRows, cloudRow, directory: dir, ...(host ? { hostUnitId: host.unitId ?? host.selfUnitId ?? null } : {}), ...(units === null ? { lanOk: {} } : {}) })
    if (sharedKnown) sharedListener?.(sharedKnown)
    if (cloudKnown) cloudListener?.(cloudRow?.id ?? null, !!cloudRow && !!cloudUnitUrl(cloudRow))
    // 账号可以有、目录里却没有这一行:还没开通(或正在开),只有它自己的接口说得清
    if (cloudKnown && !cloudRow && dir?.sources.personal === 'ok') void useCloudUnit.getState().refresh()
    // 登记在名下的公共 / 组织 Unit 也走设备通路:同样探直连(它们不在 units 里)
    const probe = [...(units ?? []), ...(units === null ? [] : lanProbeTargets(dir?.rows ?? []))]
    for (const u of probe) {
      if (!u.lanUrl || !t?.unitsProbeLan) continue
      void t.unitsProbeLan(u.lanUrl)
        .then((meta) => lanProbeMatches(meta, u.id), () => false)
        .then((ok) => { if (my === seq && get().lanOk[u.id] !== ok) set((s) => ({ lanOk: { ...s.lanOk, [u.id]: ok } })) })
    }
  },
}))
