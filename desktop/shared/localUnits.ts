/**
 * 本机多 Unit:同一份安装在这台电脑上再跑一份自成一体的 Forsion(自己的登录、配置、Agent、插件、对话、智库清单、引擎)。
 *
 * 一个本机 Unit = 一个文件夹:
 *   <dir>/forsion-unit.json   标记文件(身份、名字、图标、所属通道),名字和图标以它为准
 *   <dir>/home/               引擎 home(TANGU_HOME)
 *   <dir>/app-data/           Electron userData
 *   <dir>/Forsion/            工作区(缺省智库、Sessions、Coding 项目)
 *
 * 默认那台(~/.forsion + 系统应用数据目录)不搬家,也不算「文件夹 Unit」。
 * 名册(这台电脑上登记了哪些文件夹 Unit)放在默认那台的 userData 里,所有实例共读;只记 id + 路径。
 * 启动参数只带 id(LOCAL_UNIT_ARG=<id>),路径一律从名册取,再和标记文件里的 id、通道核对 —— 参数和链接里不出现路径。
 *
 * 本文件只放主进程与渲染层共用的类型和纯函数,不碰 fs / electron。
 */

import type { UnitLook } from './unitSwitch'

/** 文件夹里的标记文件名。 */
export const LOCAL_UNIT_MARKER = 'forsion-unit.json'
/** 名册文件名(在默认那台的 userData 下)。 */
export const LOCAL_UNIT_REGISTRY = 'local-units.json'
/** 启动参数:`--forsion-unit=<id>`。 */
export const LOCAL_UNIT_ARG = '--forsion-unit'
/** 与 LOCAL_UNIT_ARG 同时出现:叫已在跑的那份文件夹 Unit 退出;没在跑就什么也不做、立刻退出。 */
export const LOCAL_UNIT_QUIT_ARG = '--forsion-unit-quit'
/** 与 LOCAL_UNIT_ARG 同时出现:收着窗口起来(个人那份在后台拉起组织的 Unit)。已经在跑就什么也不做。 */
export const LOCAL_UNIT_BACKGROUND_ARG = '--forsion-unit-background'
/** 为了把窗口交过来才拉起的(个人和组织都用)。请求已经撤了 = 留在后台,不露面。 */
export const LOCAL_UNIT_SWITCH_ARG = '--forsion-unit-switch'

/** 文件夹内的子目录名。 */
export const LOCAL_UNIT_DIRS = { home: 'home', appData: 'app-data', workspace: 'Forsion' } as const

/** stable = 安装版,dev = 开发版;两边各有各的名册,跨通道打开一律拒绝。 */
export type LocalUnitChannel = 'stable' | 'dev'

/** 这台 Unit 属于哪个组织(哪个云账号下的)。带它的 Unit 不参加任何按账号的同步(electron/hostRole.ts 的 accountSyncAllowed)。 */
export interface LocalUnitOrg { id: string; accountId: string }

export interface LocalUnitMarker {
  /** 2 = 组织的 Unit(必带 org)。不认识 org 的旧版本只收 1,遇到 2 会拒绝打开。组织的 Unit 若也写 1,旧版本就会
   *  把它当普通 Unit 按账号同步,改名时还会把 org 写丢。 */
  schema: 1 | 2
  /** uuid,创建时生成,之后不变。 */
  id: string
  name: string
  /** 图标:emoji 或宿主图标名(与 Space 图标同一套取值)。 */
  icon: string
  channel: LocalUnitChannel
  createdAt: number
  org?: LocalUnitOrg
}

export interface LocalUnitRegistryEntry {
  id: string
  /** 绝对路径(realpath 后)。 */
  path: string
  addedAt: number
}

export interface LocalUnitRegistry {
  schema: 1
  units: LocalUnitRegistryEntry[]
}

/**
 * running   文件夹 Unit 正在跑(run 记录里的 pid 还活着)
 * stopped   没在跑
 * missing   名册里有、文件夹或标记文件不在了(搬走 / 删了 / 外接盘没插)
 * mismatch  标记文件在,但 id 或通道对不上名册
 */
export type LocalUnitState = 'running' | 'stopped' | 'missing' | 'mismatch'

/** 组织的 Unit 为什么打不开(electron/orgLock.ts):removed = 云端说这个账号不在组织里了;unverified = 连续 14 天没核对成功;
 *  unreadable = 上次的核对结果读不出,要联网核对一次。 */
export type OrgLockReason = 'removed' | 'unverified' | 'unreadable'

export type UnitUnread = number | true
/** 别的进程或页面报来的未读;不认识的都当没有。 */
export const parseUnitUnread = (raw: unknown): UnitUnread | 0 =>
  raw === true ? true : typeof raw === 'number' && raw > 0 && Number.isFinite(raw) ? Math.min(9_999, Math.ceil(raw)) : 0

export interface LocalUnitRow {
  id: string
  name: string
  icon: string
  /** 绝对路径。 */
  path: string
  /** 给人看的路径(家目录缩成 ~)。 */
  displayPath: string
  state: LocalUnitState
  /** 组织的 Unit 才有。 */
  org?: LocalUnitOrg
  /** 组织的 Unit 试了几次都没能在后台跑起来(只有默认那台知道)。 */
  backgroundFailed?: true
  /** 组织的 Unit 锁着:点它只会打开锁定窗口。 */
  locked?: OrgLockReason
  /** 组织的 Unit 里等着用户看的条数;true = 有,但不知道几条。没有 / 它没连着 = 不带(只有默认那台知道)。 */
  unread?: UnitUnread
  /** 这一行就是当前这个进程自己。 */
  current: boolean
}

export type LocalUnitSelf =
  | { kind: 'default' }
  | { kind: 'folder'; id: string; name: string; icon: string; path: string; displayPath: string }

export interface LocalUnitsSnapshot {
  self: LocalUnitSelf
  /** 只有文件夹 Unit;默认那台不在里面(面板里它是「这台电脑」那一行)。 */
  units: LocalUnitRow[]
  /** 名册读不出来 ≠ 空:unreadable 时 units 为空数组,界面要说「读不出」,写操作一律被拒。 */
  registry: 'ok' | 'unreadable'
  /** 「新建」对话框里缺省的父目录(安装版 ~/Forsion Units,开发版 ~/.forsion-dev-units)。 */
  defaultParent: string
  /** 同上,给人看的写法。 */
  defaultParentDisplay: string
}

export type LocalUnitsErrorCode =
  | 'name_invalid'       // 名字空、过长、或只剩不能做文件夹名的字符
  | 'path_exists'        // 目标文件夹已存在
  | 'parent_invalid'     // 父目录不是绝对路径 / 不存在 / 不可写
  | 'not_a_unit'         // 选的文件夹里没有可读的标记文件
  | 'channel_mismatch'   // 标记文件属于另一个通道(安装版 / 开发版)
  | 'duplicate_id'       // 这个 id 已登记在另一个仍然存在的文件夹上(多半是拷贝出来的)
  | 'registry_unreadable'
  | 'not_found'          // 名册里没有这个 id
  | 'is_self'            // 不能对当前这份自己做这件事(比如从列表移除)
  | 'cancelled'          // 用户在系统对话框里取消
  | 'io'

/**
 * 失败时:
 *  · code —— 渲染层按它给出说明(主依据);
 *  · message —— **只**放一句给用户看的话,主进程已按当前界面语言(和主进程对话框同一个语言源)翻好,有就原样显示;
 *    目前会带它的:not_a_unit(文件夹和这台电脑自己的数据重叠)、parent_invalid(同上)、
 *    io(开着的 Unit 不能从列表移除 / 原文件夹读不出没法判断是不是拷贝 / 没能启动 Forsion);
 *  · detail —— 给日志的原文(errno、名册解析错误、内部原因,英文),**绝不**显示给用户。
 */
export type LocalUnitsResult<T extends object = object> = ({ ok: true } & T) | { ok: false; code: LocalUnitsErrorCode; message?: string; detail?: string }

/** 渲染层看到的接口(window.tangu.localUnits);只在主窗、有本机引擎的产品形态、且不是插件沙箱时存在。 */
/** 个人这边的商业版归谁(electron/businessPlace.ts)。unitIds = 接手的那些组织 Unit;owner = 当时的账号和它的组织。 */
export interface BusinessPlace { state: 'here' | 'waiting' | 'moved'; unitIds: string[]; owner?: { accountId: string; orgIds: string[] } }

export interface LocalUnitsApi {
  list(): Promise<LocalUnitsSnapshot>
  /** 新建并登记;parentDir 缺省 = snapshot.defaultParent。不自动打开。 */
  create(input: { name: string; icon: string; parentDir?: string }): Promise<LocalUnitsResult<{ unit: LocalUnitRow }>>
  /** 弹系统对话框选新建位置的父目录;取消 → null。 */
  chooseParent(): Promise<{ path: string; display: string } | null>
  /** 弹系统对话框选一个已有的 Unit 文件夹并登记。 */
  addExisting(): Promise<LocalUnitsResult<{ unit: LocalUnitRow }>>
  /** 打开:文件夹 Unit 起一个新进程(已在跑就叫到前面);'default' = 叫出默认那台。 */
  open(id: string | 'default', look?: UnitLook): Promise<LocalUnitsResult>
  /** 原地切换:只在「个人」('default')和组织的 Unit 之间。对方的窗口出来之后这边才收起;不成 = 留在原地。 */
  switchTo(id: string | 'default', look?: UnitLook): Promise<LocalUnitsResult>
  /** 不去了:对方还没露面就一定留在这里,那次 switchTo 回 cancelled。 */
  cancelSwitch(): Promise<void>
  /** 还在等对方准备;对方已经在露面、或者没在切 = false。 */
  switchWaiting(): Promise<boolean>
  /** 组织的 Unit 文件夹没了(state = missing),重新建一份空的。只有默认那台能做。 */
  rebuildOrg(id: string): Promise<LocalUnitsResult>
  /** 切过来的那边带来的外观和语言(这一份正在跑的时候)。 */
  onLook(cb: (look: UnitLook) => void): () => void
  /** 主进程要这边把窗口交给 to(点了那边的通知、关掉了组织的窗口):接着调 switchTo。 */
  onHandOver(cb: (to: string) => void): () => void
  /** 个人那份报自己现在的外观和语言,主进程转给收着的组织 Unit。 */
  reportLook(look: UnitLook): void
  /** 组织的 Unit 报给个人那份:商业版在这里能用了没有。 */
  reportBusiness(ready: boolean): void
  /** 组织的 Unit 报给个人那份:有几条等着看(0 = 没有)。 */
  reportUnread(unread: UnitUnread | 0): void
  /** 个人这边的商业版现在归谁;每个窗口都问。 */
  businessPlace(): Promise<BusinessPlace>
  onBusinessPlace(cb: (place: BusinessPlace) => void): () => void
  rename(id: string, patch: { name?: string; icon?: string }): Promise<LocalUnitsResult<{ unit: LocalUnitRow }>>
  /** 在访达 / 资源管理器 / 文件管理器里显示文件夹。 */
  reveal(id: string): Promise<LocalUnitsResult>
  /** 只从名册拿掉,文件夹和里面的数据都不动。 */
  remove(id: string): Promise<LocalUnitsResult>
  /** 图标:渲染层画好的 1024px PNG data URL(同 Space 的「添加到桌面」);不给 = 系统的通用 App 图标。
   *  fallbackName:名字洗空时的本地化缺省名。开发版一律 { ok: false, code: 'io', detail: 'unpackaged' }(渲染层据此换一句「只在安装版里可用」)。 */
  addToDesktop(id: string, opts?: { iconPng?: string; fallbackName?: string }): Promise<LocalUnitsResult>
  /** Windows Folder Unit main window only. The glyph must match the current Unit marker. */
  setTaskbarIcon?(glyph: string, iconPng: string): Promise<boolean>
  /** 名册、标记文件或运行状态变了(任一实例改的都算)。 */
  onChanged(cb: () => void): () => void
}

/** 名字 → 文件夹名:去掉路径分隔符和控制字符、首尾空白与点;空了返回 null。上限 64 个字符。 */
export function localUnitFolderName(name: string): string | null {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim()
  if (!cleaned) return null
  return Array.from(cleaned).slice(0, 64).join('').trim() || null
}

/** 名字是否可用(界面先判一次,主进程再判一次)。 */
export function isValidLocalUnitName(name: string): boolean {
  const trimmed = name.trim()
  return trimmed.length > 0 && Array.from(trimmed).length <= 64 && localUnitFolderName(trimmed) !== null
}

/** 解析标记文件内容;任何一处不对都返回 null(调用方把 null 当「不知道」,不是「空」)。 */
export function parseLocalUnitMarker(raw: unknown): LocalUnitMarker | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Record<string, unknown>
  const org = parseLocalUnitOrg(m.org)
  // schema 1 不许带 org、schema 2 必须带:两者对不上 = 看不懂,不猜成「普通 Unit」
  if (m.schema === 1 ? m.org !== undefined : m.schema !== 2 || !org) return null
  if (typeof m.id !== 'string' || !/^[0-9a-f-]{8,64}$/i.test(m.id)) return null
  if (typeof m.name !== 'string' || !m.name.trim()) return null
  if (typeof m.icon !== 'string') return null
  if (m.channel !== 'stable' && m.channel !== 'dev') return null
  if (typeof m.createdAt !== 'number' || !Number.isFinite(m.createdAt)) return null
  const base = { id: m.id, name: m.name, icon: m.icon, channel: m.channel, createdAt: m.createdAt } as const
  return org ? { schema: 2, ...base, org } : { schema: 1, ...base }
}

/** 组织 id 与账号 id:非空、不含控制字符、长度有上限;不对 → null。 */
export function parseLocalUnitOrg(raw: unknown): LocalUnitOrg | null {
  if (!raw || typeof raw !== 'object') return null
  const { id, accountId } = raw as Record<string, unknown>
  // eslint-disable-next-line no-control-regex
  const ok = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 512 && !/[\u0000-\u001f\u007f]/.test(v)
  return ok(id) && ok(accountId) ? { id, accountId } : null
}

/** 解析名册;结构不对返回 null(= 读不出,不是空名册)。重复 id 只留第一条。 */
export function parseLocalUnitRegistry(raw: unknown): LocalUnitRegistry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.schema !== 1 || !Array.isArray(r.units)) return null
  const seen = new Set<string>()
  const units: LocalUnitRegistryEntry[] = []
  for (const u of r.units) {
    if (!u || typeof u !== 'object') return null
    const e = u as Record<string, unknown>
    if (typeof e.id !== 'string' || typeof e.path !== 'string' || typeof e.addedAt !== 'number') return null
    if (seen.has(e.id)) continue
    seen.add(e.id)
    units.push({ id: e.id, path: e.path, addedAt: e.addedAt })
  }
  return { schema: 1, units }
}
