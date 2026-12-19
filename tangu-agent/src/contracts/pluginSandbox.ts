/**
 * 插件沙箱(Plugin Sandbox)的线上形状:引擎工具 plugin_sandbox / plugin_sandbox_inspect、桌面渲染层的能力面与卡片、
 * 桌面主进程的沙箱控制器三方共用。契约正典 tangu-agent/docs/plugin-sandbox.md。
 *
 * 通道是 client_cmd(services/clientAck.ts):能力 `plugin.sandbox`,命名空间 `plugin`,只给桌面端(toolRegistry CLIENT_FOR_NS)。
 * 沙箱 = 桌面宿主按需另起的一份 Forsion 进程(独立 userData / 数据目录 / 智库、未登录、不起引擎),只装这一个插件的开发副本。
 *
 * ⚠️ 状态里的文本(插件名、console、报错、视图名)全是**插件自己说的**:进模型上下文前圈成数据区,渲染时只当纯文本。
 */

export const PLUGIN_SANDBOX_CAPABILITY = 'plugin.sandbox'
/** 11-15 起的桌面多声明这一个:认得 settings 动作、`window` 参数和 command 的 `allowPending`。老桌面不认 window,
 *  会把「设置窗口里的点击」静默做在主窗上 —— 引擎没看到它就不发这几样(settings 直接说桌面太旧)。 */
export const PLUGIN_SANDBOX_V2_CAPABILITY = 'plugin.sandbox-v2'
/** 12-09 起的桌面多声明这一个:认得 samples 动作(跑被测拓展自带的样例)。command 带回返回值不需要它(老桌面不带就不报)。 */
export const PLUGIN_SANDBOX_SAMPLES_CAPABILITY = 'plugin.sandbox-samples'
/** Real installation is a separate host action. Never dispatch it as a SandboxOp. */
export const PLUGIN_INSTALL_ZIP_CAPABILITY = 'plugin.install-zip'
/** 12-19 起的桌面在「拓展的工具和技能」(pluginAddonEngineEnabled,启动快照)开着时多声明这一个:这台收拓展带的工具和技能。
 *  plugin_sandbox_inspect 的 addon_engine 动作只看它(引擎本地答,不发给桌面),模型不用先写一份包进沙箱去撞状态。 */
export const PLUGIN_ADDON_ENGINE_CAPABILITY = 'plugin.addon-engine'
/** 带工具 / 技能的拓展要写的最低 minAppVersion;和桌面 shared/amadeus/ipc.ts 的 ADDON_ENGINE_MIN_APP_VERSION 一致(桌面测试核)。 */
export const ADDON_ENGINE_MIN_APP = '2.15.3'
export const PLUGIN_SANDBOX_NS = 'plugin'

/** plugin_sandbox(起停,要审批)的动作。 */
export const SANDBOX_CONTROL_OPS = ['start', 'stop', 'reset'] as const
/** plugin_sandbox_inspect(只看 / 在沙箱里点,不审批)的动作。read 之后的几个(11-03 起)、settings(11-15 起)老桌面不认,回 unknown。 */
export const SANDBOX_INSPECT_OPS = ['status', 'screenshot', 'logs', 'command', 'read', 'click', 'type', 'press', 'scroll', 'space', 'files', 'settings', 'samples'] as const
/** read / click / type / press / scroll / screenshot 的 `window`:缺省主窗;settings = settings 动作打开的设置窗口(11-15 起)。 */
export const SANDBOX_WINDOWS = ['main', 'settings'] as const
/** 会动沙箱界面的那几个:做完等界面落定、截一张,带上这期间插件新写的 console 与弹出的提示。 */
export const SANDBOX_INPUT_OPS = ['click', 'type', 'press', 'scroll', 'space'] as const
export type SandboxOp = (typeof SANDBOX_CONTROL_OPS)[number] | (typeof SANDBOX_INSPECT_OPS)[number]
export const isSandboxOp = (v: unknown): v is SandboxOp =>
  (SANDBOX_CONTROL_OPS as readonly string[]).includes(v as string) || (SANDBOX_INSPECT_OPS as readonly string[]).includes(v as string)

export type SandboxState = 'starting' | 'running' | 'failed' | 'blocked' | 'stopped'
export type SandboxLogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug'

export interface SandboxStatus {
  v: 1
  state: SandboxState
  pluginId: string
  name: string
  version: string
  /** 插件项目目录(桌面本机的绝对路径)。 */
  dir: string
  /** 这次加载注册的视图 id(不带 `plugin:<id>:` 前缀)。 */
  views: string[]
  /** 插件带的、这次显示出来的 Space(slug)。 */
  spaces: string[]
  /** 插件带的、被宿主跳过的 Space 与原因(英文,给模型)。 */
  hiddenSpaces: Array<{ slug: string; reason: string }>
  setupError: string | null
  /** 宿主拒载的原因(apiVersion / minAppVersion / 清单坏 / 自定义文件类型)。 */
  blocked: string | null
  mountErrors: Array<{ view: string; message: string }>
  /** 这个插件自己的 console(最近若干条)。 */
  logs: Array<{ level: SandboxLogLevel; text: string }>
  warnCount: number
  errorCount: number
  /** 自启动以来加载了几次(保存即重载会累加)。 */
  loads: number
  /** 用户此刻正在用沙箱窗口(它在前台)。窗口平时压在普通窗口之下,看得见不算。 */
  windowVisible: boolean
  // ── 11-03 起(老桌面不报:解析成空值)──
  /** 沙箱自己的智库(桌面本机的绝对路径);插件读写笔记落在这里。 */
  vault: string
  /** 沙箱窗口此刻在哪个 Space。 */
  activeSpace: string | null
  /** 最近弹出的提示(toast),旧的在前。 */
  notices: Array<{ level: string; text: string }>
  /** 正开着的原生对话框(文件选择 / 消息框):它挡着界面,截图里看不见。 */
  dialog: { kind: 'open' | 'save' | 'message'; title: string } | null
  /** 下一个文件对话框已经备好的答案(files 动作):paths = 备了路径,cancel = 会当用户点了取消。 */
  filesArmed: 'paths' | 'cancel' | null
  // ── 11-28 起:父进程比对用户那份 Forsion 的插件文件夹后填上(子进程不报;老桌面 = null)──
  /** 这份开发副本装没装进用户自己的 Forsion,装的是不是同一份。 */
  installed: SandboxInstalled | null
  // ── 12-05 起:被测的是插件拓展(manifest `extends`)时父进程填上(普通插件 / 老桌面 = null)──
  /** 沙箱从用户那份 Forsion 拷进来的原插件,和用户那份的「插件拓展」开关。叠在两个原插件上的适配拓展:= 第一个(extends[0])。 */
  addon: SandboxAddon | null
  // ── 12-09 起(插件拓展第 2 期第 5 步「适配拓展」):父进程填,子进程不报;老桌面不报 = [] ──
  /** 被测拓展的全部原插件,按 extends 的顺序一项一个(没装的那项 found = false):单原插件的拓展 = [addon],适配拓展 = 两项;
   *  普通插件 = []。没有这一项的老桌面看 addon。 */
  addons: SandboxAddon[]
  // ── 12-18 起(插件拓展第 5 期第 5 步):父进程填,子进程不报;老桌面不报 = false ──
  /** 被测拓展带工具或技能(tangu-plugins/、skills/),而且用户那份 Forsion 开着「拓展的工具和技能」:
   *  这时「安装到我的 Forsion」对它放开,工具和技能只有装进去之后才进引擎(「在 Forsion 中加载」只管界面那一半)。普通插件 = false。 */
  addonInstall: boolean
}
/** 状态里 addons 最多几项(manifest extends 最多两项:ipc.ts ADDON_MAX_BASES)。 */
export const SANDBOX_ADDON_BASES_MAX = 2

/**
 * 被测插件是拓展时:沙箱同时装上原插件(从用户那份 Forsion 的 plugins/ 里按包名找、只拷包),沙箱自己的「插件拓展」开关打开。
 * found = 用户那份装着原插件(folder = 它在 plugins/ 下的目录名,商店装的是 market-…;version = 装着的版本);没装 = false,拓展在沙箱里没有原插件可叠。
 * hostSwitch = 用户那份 Forsion 的「插件拓展」开关(设置 › 插件 › 已安装插件，改了要重启):关着时拓展在用户那份里不会跑;null = 不知道。
 */
export interface SandboxAddon {
  base: string
  found: boolean
  folder: string
  version: string
  hostSwitch: boolean | null
}
export function parseSandboxAddon(v: unknown): SandboxAddon | null {
  const r = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  if (!r || typeof r.base !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.base)) return null
  return {
    base: r.base,
    found: r.found === true,
    folder: typeof r.folder === 'string' && /^[^/\\]{1,120}$/.test(r.folder) ? r.folder : '',
    version: typeof r.version === 'string' ? r.version.slice(0, 40) : '',
    hostSwitch: typeof r.hostSwitch === 'boolean' ? r.hostSwitch : null,
  }
}

/**
 * 用户那份 Forsion 里这个插件的安装情况(按 `<forsionHome>/plugins/<id>` 与沙箱目录逐文件比内容,跳过 node_modules / .git):
 * none = 没装;same = 装的就是这一份;older = 装过,之后沙箱里这份改过(changed = 不同的文件数);
 * store = 同一个插件以别的目录名装着(多半是商店的 market-…),要先卸载那份才能装这份;unknown = 太大没比 / 读不了。
 */
export type SandboxInstalledState = 'none' | 'same' | 'older' | 'store' | 'unknown'
export interface SandboxInstalled {
  state: SandboxInstalledState
  /** 装着的那份的版本号(none / unknown = '')。 */
  version: string
  /** older:和沙箱里这份不同的文件数(多出、少了、内容不同都算)。 */
  changed: number
  /** store:装着的那份在 plugins/ 下的目录名。 */
  folder: string
}
const INSTALLED_STATES: readonly SandboxInstalledState[] = ['none', 'same', 'older', 'store', 'unknown']
export function parseSandboxInstalled(v: unknown): SandboxInstalled | null {
  const r = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  if (!r || !INSTALLED_STATES.includes(r.state as SandboxInstalledState)) return null
  const version = typeof r.version === 'string' ? r.version.slice(0, 40) : ''
  const changed = typeof r.changed === 'number' && Number.isFinite(r.changed) && r.changed >= 0 ? Math.floor(r.changed) : 0
  const folder = typeof r.folder === 'string' && /^[^/\\]{1,120}$/.test(r.folder) ? r.folder : ''
  return { state: r.state as SandboxInstalledState, version, changed, folder }
}

/** 动作做完的回执(read / click / type / press / scroll / space / files / settings),挂在桌面回来的 text 的 `action` 键上。
 *  command 另有一个键:`command: { pending: true }` = 命令开始了、一两秒内没跑完(多半在等它自己弹的框;11-15 起);
 *  `command: { result: SandboxCommandValue }` = 跑完了,命令函数的返回值(12-09 起,见下)。 */
export interface SandboxActionReport {
  /** 宿主的话(英文):做了什么。 */
  did: string
  /** 点 / 输入的那个元素在页面上叫什么(插件的字)。 */
  target: string
  /** read:页面大纲,每行一个元素,`[e12]` 是之后 click / type 能用的引用(插件的字)。 */
  outline: string
  /** 动作期间插件新写的 console。 */
  newLogs: Array<{ level: SandboxLogLevel; text: string }>
  /** 动作期间弹出的提示。 */
  newNotices: string[]
}

const LEVELS: readonly SandboxLogLevel[] = ['log', 'info', 'warn', 'error', 'debug']
const STATES: readonly SandboxState[] = ['starting', 'running', 'failed', 'blocked', 'stopped']
export const SANDBOX_LIMITS = { name: 120, dir: 1024, item: 120, list: 40, text: 2000, logs: 40, logText: 500, reason: 400, notices: 8 } as const
/** read 的大纲上限:和状态(≤ SANDBOX_STATUS_BUDGET)一起放进 client_cmd 结果 text 的 48k 帽。 */
export const SANDBOX_OUTLINE_BUDGET = 16_000
const DIALOG_KINDS = ['open', 'save', 'message'] as const
const ARMED = ['paths', 'cancel'] as const
/** 整份状态(按 embedSandboxStatus 的转义后长度算)的上限:要在 client_cmd 结果 text 的 48k 帽、和工具结果的 48k 帽里都放得下。 */
export const SANDBOX_STATUS_BUDGET = 24_000

const s = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x).slice(0, SANDBOX_LIMITS.list).map((x) => x.slice(0, SANDBOX_LIMITS.item)) : []

/** 来自桌面(经网关,不可信)的状态 → 规整后的形状;不像状态就回 null。引擎与卡片都过这一道。 */
export function parseSandboxStatus(raw: unknown): SandboxStatus | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.v !== 1 || !STATES.includes(o.state as SandboxState)) return null
  const pluginId = s(o.pluginId, 64)
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(pluginId)) return null
  const pairs = <K extends string, L extends string>(v: unknown, a: K, b: L, max: number): Array<Record<K | L, string>> =>
    Array.isArray(v)
      ? v.slice(0, SANDBOX_LIMITS.list).flatMap((x) => {
        const r = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
        return r && typeof r[a] === 'string' ? [{ [a]: s(r[a], SANDBOX_LIMITS.item), [b]: s(r[b], max) } as Record<K | L, string>] : []
      })
      : []
  const logs = Array.isArray(o.logs)
    ? o.logs.slice(-SANDBOX_LIMITS.logs).flatMap((x) => {
      const r = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
      return r && typeof r.text === 'string'
        ? [{ level: LEVELS.includes(r.level as SandboxLogLevel) ? (r.level as SandboxLogLevel) : 'log', text: s(r.text, SANDBOX_LIMITS.logText) }]
        : []
    })
    : []
  return fitSandboxStatus({
    v: 1,
    state: o.state as SandboxState,
    pluginId,
    name: s(o.name, SANDBOX_LIMITS.name) || pluginId,
    version: s(o.version, 40),
    dir: s(o.dir, SANDBOX_LIMITS.dir),
    views: strs(o.views),
    spaces: strs(o.spaces),
    hiddenSpaces: pairs(o.hiddenSpaces, 'slug', 'reason', SANDBOX_LIMITS.reason),
    setupError: typeof o.setupError === 'string' && o.setupError ? s(o.setupError, SANDBOX_LIMITS.text) : null,
    blocked: typeof o.blocked === 'string' && o.blocked ? s(o.blocked, SANDBOX_LIMITS.reason) : null,
    mountErrors: pairs(o.mountErrors, 'view', 'message', SANDBOX_LIMITS.text),
    logs,
    warnCount: n(o.warnCount),
    errorCount: n(o.errorCount),
    loads: n(o.loads),
    windowVisible: o.windowVisible === true,
    vault: s(o.vault, SANDBOX_LIMITS.dir),
    activeSpace: typeof o.activeSpace === 'string' && o.activeSpace ? s(o.activeSpace, SANDBOX_LIMITS.item) : null,
    notices: Array.isArray(o.notices)
      ? o.notices.slice(-SANDBOX_LIMITS.notices).flatMap((x) => {
        const r = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
        return r && typeof r.text === 'string' ? [{ level: s(r.level, 16) || 'info', text: s(r.text, SANDBOX_LIMITS.logText) }] : []
      })
      : [],
    dialog: dialogOf(o.dialog),
    filesArmed: (ARMED as readonly string[]).includes(o.filesArmed as string) ? (o.filesArmed as SandboxStatus['filesArmed']) : null,
    installed: parseSandboxInstalled(o.installed),
    addon: parseSandboxAddon(o.addon),
    addons: Array.isArray(o.addons)
      ? o.addons.slice(0, SANDBOX_ADDON_BASES_MAX).flatMap((x) => { const a = parseSandboxAddon(x); return a ? [a] : [] })
      : [],
    addonInstall: o.addonInstall === true,
  })
}

function dialogOf(v: unknown): SandboxStatus['dialog'] {
  const r = v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  return r && (DIALOG_KINDS as readonly string[]).includes(r.kind as string) ? { kind: r.kind as 'open' | 'save' | 'message', title: s(r.title, SANDBOX_LIMITS.reason) } : null
}

/** 桌面回来的 text 里 `action` 那一段 → 规整后的回执;没有 / 不像就回 null。 */
export function parseSandboxAction(raw: unknown): SandboxActionReport | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.did !== 'string' || !o.did) return null
  const logs = Array.isArray(o.newLogs)
    ? o.newLogs.slice(-SANDBOX_LIMITS.logs).flatMap((x) => {
      const r = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
      return r && typeof r.text === 'string' ? [{ level: LEVELS.includes(r.level as SandboxLogLevel) ? (r.level as SandboxLogLevel) : 'log', text: s(r.text, SANDBOX_LIMITS.logText) }] : []
    })
    : []
  return {
    did: s(o.did, SANDBOX_LIMITS.reason),
    target: s(o.target, SANDBOX_LIMITS.reason),
    outline: s(o.outline, SANDBOX_OUTLINE_BUDGET),
    newLogs: logs,
    newNotices: Array.isArray(o.newNotices) ? o.newNotices.filter((x): x is string => typeof x === 'string').slice(-SANDBOX_LIMITS.notices).map((x) => x.slice(0, SANDBOX_LIMITS.logText)) : [],
  }
}

/** 超预算就轮流丢最早的 console 与最后的挂载报错,还不够再丢别的列表尾巴:截断 JSON 会让整份状态解析不出来,宁可少几条。 */
function fitSandboxStatus(st: SandboxStatus): SandboxStatus {
  const over = (): boolean => embedSandboxStatus(st).length > SANDBOX_STATUS_BUDGET
  // ponytail: 每丢一轮重算一次(O(n²),n ≤ 40),只在超预算时才走到
  while (over() && (st.logs.length || st.mountErrors.length || st.notices.length)) { st.logs.shift(); st.mountErrors.pop(); st.notices.shift() }
  for (const list of [st.hiddenSpaces, st.views, st.spaces] as unknown[][]) while (over() && list.length) list.pop()
  return st
}

/** 工具结果末尾挂一份状态,卡片据此重画历史(实时状态另向桌面要)。标签名不能出现在插件文本里:文本先换掉尖括号。 */
const TAG = 'sandbox-status'
export function embedSandboxStatus(status: SandboxStatus): string {
  return `<${TAG}>${JSON.stringify(status).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}</${TAG}>`
}
export function extractSandboxStatus(result: string | undefined): SandboxStatus | null {
  if (!result) return null
  const m = result.match(new RegExp(`<${TAG}>([\\s\\S]*?)</${TAG}>\\s*$`))
  if (!m) return null
  try { return parseSandboxStatus(JSON.parse(m[1])) } catch { return null }
}

// ── 命令的返回值(12-09 起,插件拓展第 2 期第 4 步「样例」)────────────────────────────────────────────────
//
// 沙箱跑完一条命令后把命令函数的返回值带回来(以前只回成没成)。只认纯数据:null / 布尔 / 有限数 / 字符串 / 数组 / 普通对象
// (对象里值为 undefined 的键照 JSON 丢掉);别的(函数、Date、Map、类实例、BigInt、NaN、循环引用、嵌套过深)整个算「不能序列化」,
// 不悄悄转成别的样子。序列化后超过上限也不截断,给「太大」的标记。返回 undefined(没有 return)单独一种,和「老桌面没报」分开:
// 老桌面根本没有这个键。

/** 返回值序列化后的上限(UTF-8 字节):和状态一起放进 client_cmd 结果 text 的 48k 帽,留足余量。 */
export const SANDBOX_COMMAND_VALUE_MAX = 16 * 1024
/** 嵌套最深几层。 */
export const SANDBOX_COMMAND_VALUE_DEPTH = 32

export type SandboxCommandValue =
  | { kind: 'value'; value: unknown }
  | { kind: 'undefined' }
  | { kind: 'too-large'; bytes: number }
  | { kind: 'not-serializable'; reason: string }

const utf8Bytes = (text: string): number => {
  let b = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) b += 1
    else if (c < 0x800) b += 2
    else if (c >= 0xd800 && c <= 0xdbff) { b += 4; i++ }
    else b += 3
  }
  return b
}

/** 一个值能不能原样走 JSON:能 → null;不能 → 原因(英文,给作者 / 模型看)。 */
function notPlain(v: unknown, depth: number, seen: Set<object>): string | null {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return null
  if (typeof v === 'number') return Number.isFinite(v) ? null : `${v} is not a JSON number`
  if (typeof v === 'undefined') return null // 只在对象的值里走到(JSON 丢掉这个键);数组里的另判
  if (typeof v !== 'object') return `a ${typeof v} is not plain data`
  if (depth > SANDBOX_COMMAND_VALUE_DEPTH) return `nested deeper than ${SANDBOX_COMMAND_VALUE_DEPTH} levels`
  if (seen.has(v)) return 'it refers to itself (a cycle)'
  seen.add(v)
  try {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (x === undefined) return 'an array holds undefined'
        const why = notPlain(x, depth + 1, seen)
        if (why) return why
      }
      return null
    }
    const proto = Object.getPrototypeOf(v)
    if (proto !== Object.prototype && proto !== null) return `a ${(v as object).constructor?.name || 'class instance'} is not plain data`
    for (const x of Object.values(v as Record<string, unknown>)) {
      const why = notPlain(x, depth + 1, seen)
      if (why) return why
    }
    return null
  } finally { seen.delete(v) }
}

/** 命令函数的返回值 → 带回去的那一份(沙箱子进程里调)。 */
export function toSandboxCommandValue(v: unknown, maxBytes = SANDBOX_COMMAND_VALUE_MAX): SandboxCommandValue {
  // 永不抛:取值时抛错的 getter / Proxy 也只算「不是纯数据」,命令本身照旧算跑成了(Codex 12-09)
  try { return commandValueOf(v, maxBytes) } catch (e) { return { kind: 'not-serializable', reason: `reading it threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 180)}` } }
}
function commandValueOf(v: unknown, maxBytes: number): SandboxCommandValue {
  if (v === undefined) return { kind: 'undefined' }
  const why = notPlain(v, 0, new Set())
  if (why) return { kind: 'not-serializable', reason: why.slice(0, 200) }
  let text: string
  try { text = JSON.stringify(v) } catch (e) { return { kind: 'not-serializable', reason: (e instanceof Error ? e.message : String(e)).slice(0, 200) } }
  const bytes = utf8Bytes(text)
  if (bytes > maxBytes) return { kind: 'too-large', bytes }
  return { kind: 'value', value: JSON.parse(text) }
}

/** 来自桌面(不可信)的那一份 → 规整后的;不像就回 null(= 没报,老桌面)。值再过一遍同样的检查。 */
export function parseSandboxCommandValue(raw: unknown): SandboxCommandValue | null {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (!r) return null
  if (r.kind === 'undefined') return { kind: 'undefined' }
  if (r.kind === 'too-large') return { kind: 'too-large', bytes: n(r.bytes) }
  if (r.kind === 'not-serializable') return { kind: 'not-serializable', reason: s(r.reason, 200) }
  if (r.kind === 'value' && 'value' in r) {
    const again = toSandboxCommandValue(r.value)
    return again.kind === 'undefined' ? null : again
  }
  return null
}

// ── samples 动作(12-09 起):在开着的沙箱里把被测拓展自带的样例逐条跑一遍 ─────────────────────────────────────
//
// 样例 = 拓展包里 manifest `samples` 指的那个 JSON(格式见桌面 desktop/shared/addonSamples.ts 与插件手册「拓展自带的样例」)。
// 每条用例按顺序跑几条已登记的命令,拿最后一条的返回值和期望比。回执挂在桌面回来的 text 的 `samples` 键上。

export type SandboxSampleOutcome = 'passed' | 'failed' | 'error'
export interface SandboxSampleCaseReport {
  name: string
  outcome: SandboxSampleOutcome
  /** 没过 / 出错时:哪一步(从 1 数)、期望什么、得到什么(都是截短的文字,插件的字)。 */
  step?: number
  expected?: string
  got?: string
}
export interface SandboxSamplesReport {
  /** 样例读不了 / 不是拓展 / 没带样例:说明(英文),这时 cases 为空;跑到某一步沙箱没回答(命令 20 秒没跑完 / 沙箱没了)也写在这里,
   *  说清是哪条哪步,前面跑完的照列在 cases 里。 */
  error?: string
  cases: SandboxSampleCaseReport[]
}
const OUTCOMES: readonly SandboxSampleOutcome[] = ['passed', 'failed', 'error']
export function parseSandboxSamples(raw: unknown): SandboxSamplesReport | null {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (!r || !Array.isArray(r.cases)) return null
  return {
    ...(typeof r.error === 'string' && r.error ? { error: s(r.error, SANDBOX_LIMITS.reason) } : {}),
    cases: r.cases.slice(0, SANDBOX_LIMITS.list).flatMap((x) => {
      const c = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
      if (!c || typeof c.name !== 'string' || !OUTCOMES.includes(c.outcome as SandboxSampleOutcome)) return []
      return [{
        name: s(c.name, SANDBOX_LIMITS.item),
        outcome: c.outcome as SandboxSampleOutcome,
        ...(typeof c.step === 'number' && Number.isInteger(c.step) && c.step > 0 ? { step: c.step } : {}),
        ...(typeof c.expected === 'string' ? { expected: s(c.expected, SANDBOX_LIMITS.reason) } : {}),
        ...(typeof c.got === 'string' ? { got: s(c.got, SANDBOX_LIMITS.reason) } : {}),
      }]
    }),
  }
}
