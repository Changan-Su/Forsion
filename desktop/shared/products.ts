/** Creations(造物)Space 与 Coding Studio 的产物 / git 版本契约。主进程与 renderer 公用,无 Electron 依赖。 */

/** 产物种类。新种类在 electron/productsRegistry.ts 的判型表里加一行;未知种类照常列出,只给「继续编辑」。 */
export type ProductKind = 'web' | 'plugin' | 'unknown'

export type ProductCoverSource = 'auto' | 'snapshot' | 'upload'

export interface ProductCoverBackup {
  source: 'snapshot' | 'upload'
  dataUrl: string
  updatedAt?: number
}

export interface ProductCover {
  source: ProductCoverSource
  dataUrl?: string
  updatedAt?: number
  custom?: ProductCoverBackup
  sourceUpdatedAt?: number
}

/** 项目目录里的身份文件名。id 在文件里不在路径里 → 改文件夹名 / 挪位置,快捷方式与稳定源都不死。 */
export const PRODUCT_SIDECAR = '.forsion-product.json'
/** 新铸的身份写这里 —— 项目里 Forsion 的东西都在 `.tangu/`(AGENTS.md、项目技能、计划、图标)。 */
export const PRODUCT_SIDECAR_NEW = `.tangu/${PRODUCT_SIDECAR}`
/** 身份文件的位置(相对项目根,正斜杠),也是**读序**:老版本放在根目录的那份在就以它为准 —— 老版本只认它,新旧版本对同一个文件夹
 *  必须说同一个 id;`.tangu/` 又是用户 / agent 常在项目之间整个拷来拷去的目录(模板、技能),拷进来的身份不能盖过项目自己的。
 *  其次 `.tangu/`,再兼容 `.forsion/`。已有的几份一律收敛成同一个身份,**不搬不删**。 */
export const PRODUCT_SIDECAR_PATHS = [PRODUCT_SIDECAR, PRODUCT_SIDECAR_NEW, `.forsion/${PRODUCT_SIDECAR}`] as const

/** 插件的**生效 id**:清单里的 id 合法(kebab-case)就用它,否则退回目录名,两者都不合法 → null。
 *  产物注册表与插件装载器(electron/amadeus/ipc.ts 的 pluginIdOf)**必须是同一条规则** —— 两边各判各的时,
 *  清单写 `com.demo.plugin`、目录叫 `my-plugin`,注册表报前者、装载器用后者:「在 Forsion 中加载」重载的是一个不存在的 id,
 *  Sandbox 面板永远看不到它(Codex 评审)。 */
const SAFE_PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
/** 商店新装条目的目录名 = 生效插件 id(market-<uuid>)。遥测据此认「商店插件」(frontend/src/telemetryReport.ts)。 */
export const MARKET_ITEM_ID = /^market-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export function effectivePluginId(dirName: string, manifestId: unknown): string | null {
  // New marketplace directories are immutable item identities. Names and manifest IDs
  // may coincide across publishers; settings, routes and storage must remain separate.
  if (MARKET_ITEM_ID.test(dirName)) return dirName
  if (typeof manifestId === 'string' && SAFE_PLUGIN_ID.test(manifestId)) return manifestId
  return SAFE_PLUGIN_ID.test(dirName) ? dirName : null
}

/** A bundled Space recipe names its views by the manifest id (`plugin:<id>:<view>`), but a marketplace install runs
 *  under `market-<uuid>` and registers its views there. Rewrite the recipe's own view types to the runtime id;
 *  other plugins' views and every other string stay as written. */
export function bindRecipeToPlugin(json: string, manifestId: unknown, runtimeId: string): string {
  if (typeof manifestId !== 'string' || !SAFE_PLUGIN_ID.test(manifestId) || manifestId === runtimeId) return json
  const own = `plugin:${manifestId}:`
  let changed = false
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (!v.startsWith(own) || !/^\S+$/.test(v.slice(own.length))) return v // 视图 id 不限字符集(可带 / 或中文),只排除空白
      changed = true
      return `plugin:${runtimeId}:${v.slice(own.length)}`
    }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    return v
  }
  try {
    const out = walk(JSON.parse(json))
    return changed ? JSON.stringify(out) : json
  } catch { return json } // 坏 JSON 原样交给 parseSpaceJson 报错
}

export interface ProductSummary {
  /** `p_<12hex>`;过得了 deepLinkPlan.isSafeId。 */
  id: string
  kind: ProductKind
  name: string
  /** 真实(realpath)项目根。 */
  root: string
  /** web:相对项目根的入口 html(正斜杠);其余 null。 */
  entry: string | null
  createdAt: number
  /** 项目目录 mtime,栅格排序用。 */
  updatedAt: number
  sourceUpdatedAt?: number
  /** 存在 `.forsion-connect.json` = 经 Forsion Connect 发布过。 */
  published: boolean
  /** 展示封面只存作品身份文件的元数据,不改作品源码。没有自定义封面时缺省为 auto。 */
  cover?: ProductCover
  /** 原地加入造物的外部文件夹(不在托管根里):从造物移除 = 取消登记,文件夹不动。 */
  external?: boolean
  /** 列出这一刻产物目录的身份(`dev:ino:创建时间`,见 dirIdentity.dirIdToken)。删除时连同用户确认的动作一起交回宿主:期间目录被换过(同一个 id 落到了别的文件夹)就拒绝。 */
  dirId?: string
  /** kind==='plugin':manifest.json 里的插件 id。 */
  pluginId?: string
  /** kind==='plugin':已选择「在 Forsion 中加载」(开发态加载,非隔离)。 */
  devLoad?: boolean
  /** 有「在 Forsion 中加载」的授权、但目录身份对不上了(旧记录没有创建时间 / 文件夹重建或跨卷挪过):授权不生效,Sandbox 提示再点一次加载。 */
  devLoadStale?: boolean
}

export type ProductCoverPatch = ProductCover | null

/** products:serve 的永久性拒绝(这类产物没有可当网页打开的入口)。渲染层据此判「重试无意义」——
 *  两侧引同一个常量,主进程改措辞不会让渲染层静默退回「通用错误 + 永远点不出结果的重试」。 */
export const PRODUCT_NO_WEB_ENTRY = 'product has no web entry'

export type ShortcutResult =
  | { ok: true; path: string }
  | { ok: false; code: 'unpackaged' | 'unsupported' | 'not_found' | 'error'; detail?: string }

/** none = 没有仓;owned = 我方 init 的仓(带 `.git/forsion-history` 标记);
 *  foreign = 用户自己的仓(无标记);nested = 项目落在别的仓里(toplevel ≠ 项目根)。后两者只读。 */
export type GitRepoState = 'none' | 'owned' | 'foreign' | 'nested'

export interface GitHistoryStatus {
  /** 本机找得到 git 可执行文件。false 时 History 区域改为安装建议。 */
  available: boolean
  state: GitRepoState
  /** 工作区有未提交改动(state 为 none 时恒 false)。 */
  dirty: boolean
}

/** History 面板用:writable = 本机有 git、项目是造物(托管根下 / 原地加入的外部文件夹)、且仓是我方的或尚未建仓。
 *  不是造物的目录一律只读 —— 宿主绝不在用户随手打开的目录里 `git init` / `add -A`。 */
export interface GitPanelStatus extends GitHistoryStatus {
  writable: boolean
  /** 一轮 agent 跑完宿主会不会自动存一版。托管根里的 = writable;外部造物只在我方建的仓里自动存
   *  (还没仓时要用户手动保存第一个版本,宿主绝不替用户在他的文件夹里自动 git init)。缺省按 writable。 */
  auto?: boolean
}

export interface GitVersion {
  /** 完整 commit sha。 */
  id: string
  name: string
  createdAt: number
  /** 宿主在一轮 agent 结束后自动提交的;false = 用户手动命名的版本(或外来仓里的普通提交)。 */
  auto: boolean
  /** 该提交改动的文件数。 */
  files: number
}

export interface GitRestoreSummary {
  /** 恢复前把现场提交成的备份 sha;现场本来就干净则为 null。 */
  backupId: string | null
  /** 恢复动作自身产生的新提交 sha;目标与现状一致、无需提交时为 null。 */
  restoreId: string | null
}
