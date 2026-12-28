/**
 * 这份进程是谁:唯一的角色判定(无 Electron 依赖,main.ts 启动最早期注入一次,之后只读)。
 *
 *   · 插件沙箱:用户那份 Forsion 按需另起的(pluginSandbox.ts / sandboxChild.ts),身份来自父进程给的环境变量;
 *   · 文件夹 Unit:同一份安装在这台电脑上另跑的一份自成一体的 Forsion(localUnits.ts),身份来自启动参数 --forsion-unit=<id>;
 *   · 都不是 = 「这台电脑的主人」(默认那台):只有它碰整机共享的东西 —— forsion:// 协议注册、托盘、全局快捷键、CLI、
 *     MCP 固定端口、设备互联与 Clip 的固定口、自动更新、电脑历史、写安装包图标。
 *
 * 判「是不是整机的主人」一律用 isMachineOwner();只对插件沙箱成立的事(连回父进程、不起引擎、不播种内置包)仍看沙箱身份本身。
 * 不再新增别的散判。
 */
export interface HostRole {
  pluginSandbox: boolean
  /** 文件夹 Unit 的 id;默认那台 / 插件沙箱 = null。 */
  folderUnitId: string | null
  /** 文件夹 Unit 的标记文件里写着它属于某个组织。 */
  orgUnit: boolean
}

let role: HostRole = { pluginSandbox: false, folderUnitId: null, orgUnit: false }
let decided = false

/** main.ts 在决定 userData / home 的同一段里调一次。 */
export function setHostRole(next: HostRole): void {
  role = { pluginSandbox: next.pluginSandbox, folderUnitId: next.folderUnitId, orgUnit: next.orgUnit }
  decided = true
}

export const hostRole = (): Readonly<HostRole> => role
export const isFolderUnit = (): boolean => role.folderUnitId !== null
/** 这台电脑的主人 = 既不是插件沙箱、也不是文件夹 Unit。 */
export const isMachineOwner = (): boolean => !role.pluginSandbox && role.folderUnitId === null

/**
 * 这份进程能不能参加按账号的同步(笔记、Agent、资料、设置、插件数据……)—— 唯一的判定,各条通道都只问它。
 * 同一个账号会同时登在个人那份和组织那份里,而这些同步只按账号认人:组织的 Unit 一参加,两份的内容就在云端合到一起。
 * 角色还没定下来时回 false:宁可这一刻不同步,也不在不知道自己是谁的时候上传或下拉。
 */
export const accountSyncAllowed = (): boolean => decided && !role.orgUnit
