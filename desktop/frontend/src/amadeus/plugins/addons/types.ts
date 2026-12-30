/**
 * 插件拓展契约，包括挂接种类、状态、挂接记录和 `ctx.base`。
 *
 * 拓展 = 带 manifest `extends` 的普通插件(apiVersion 2)。它对原插件做的每一件事落成挂接表里的一条记录,
 * 宿主在用的那一刻查表合成(方案 4.2 / 4.3)。这个目录的文件划分就是第 1 期的分工:
 *
 *   types.ts      本文件:种类、状态、记录、`ctx.base` 的整体形状(第 1 步定死)
 *   flag.ts       「插件拓展」开关(第 1 步)
 *   hookTable.ts  挂接表:登记、撤销(走插件那本账)、按原插件 / 拓展查、订阅变化(第 1 步)
 *   attribution.ts 宿主替拓展调它挂上去的那一步:迟到作废、出错记到哪个拓展哪一条头上(第 1 步;熔断在第 5 步)
 *   presence.ts   每种挂接「目标还在不在」的核对入口(第 1 步;第 5 步的体检逐条调)
 *   context.ts    给拓展的 ctx 装上 `ctx.base`、收走 `account.request`(第 1 步)
 *   host.ts       宿主里各调用点的入口;开关关着时原样返回(第 1 步)
 *   commands.ts   命令前后接一步、改标题 / 换键 / 隐藏(第 2 步)
 *   signals.ts    听原插件告诉宿主的事(第 3 步)
 *   data.ts       只读原插件的本地数据(第 3 步)
 *   view.ts       界面锚点与样式(第 4 步)
 *   menu.ts       往原插件请宿主弹的菜单里加一项(第 4 步)
 *   state.ts      一个拓展的整体状态,按一张优先级表推(第 2 期第 1 步)
 *   surface.ts    原插件「拓展面」按版本落盘的快照 + 每个拓展上次体检的记录(第 2 期第 1 步)
 *   dataCheck.ts  「数据格式变了 · 等你确认」:字段比对、基线与确认两份记录(第 2 期第 2 步)
 *   summary.ts    原插件换版后的那封汇总信怎么写(第 2 期第 2 步;何时发在 control.ts)
 *
 * 后面各步各改各的文件;`types.ts`(插件契约那一份)只在第 1 步加了 `ctx.base` 一个成员,类型从这里 import。
 *
 * 真 Electron 冒烟(开关关着 / 开着两半,第 7 步的总检查在它上面接着加):`npm run build && npm run check:addons`;
 * 加 `-- --baseline <main 检出>/desktop`(那边先 build)把关着那半和主线逐项比。见 scripts/addon-smoke.electron.cjs。
 */
import type { AddonCommandsMembers, AddonCommandStepOptions, AddonReplaceStep } from './commands'
import type { AddonSignalsMembers } from './signals'
import type { AddonDataMembers } from './data'
import type { AddonViewMembers } from './view'
import type { AddonMenuMembers } from './menu'

/** 一条挂接对原插件做什么(方案 4.2 三圈里的第一、二圈;第三圈「深改」不在第 1 期)。 */
export type AddonHookKind =
  /** 命令前面问一句:返回 false = 取消这一次。 */
  | 'command-before'
  /** 命令后面接一步:只在原动作成功之后跑。 */
  | 'command-after'
  /** 改命令的标题、默认键,或隐藏(不用写代码那一扇门也落成这一种)。 */
  | 'command-overlay'
  /** 听原插件经宿主做成的事:记活动、记成就、存数据、写文件。 */
  | 'signal'
  /** 只读原插件的本地数据:智库里的文件、另存的那份 JSON、数据文件夹。 */
  | 'data-read'
  /** 界面锚点:在原插件视图里某处旁边加东西。 */
  | 'view-insert'
  /** 界面锚点:听某处的事件(只听不拦)。 */
  | 'view-on'
  /** 界面锚点:读某处显示的字。 */
  | 'view-text'
  /** 往原插件请宿主弹的菜单里加一项。 */
  | 'menu-add'
  /** 圈在原插件视图里的样式。 */
  | 'style'
  | 'point'
  | 'replace'

export const ADDON_HOOK_KINDS: readonly AddonHookKind[] = [
  'command-before', 'command-after', 'command-overlay', 'signal', 'data-read',
  'view-insert', 'view-on', 'view-text', 'menu-add', 'style', 'point', 'replace',
]

/** 一条挂接此刻的状态(方案 4.5 的状态表,落到单条上)。正常运行时界面上不显示任何标签,只有不是 'ok' 才出现。 */
export type AddonHookStatus =
  /** 照常:锚点在。 */
  | 'ok'
  /** 等它登记:原插件运行中才登记的命令还没出现;出现了就挂,撤了跟着撤。这次启动结束还没出现才记成没对上。 */
  | 'waiting'
  /** 还没出现:界面锚点指的位置这次还没画出来(要点进去才有);不算错。连着 3 次打开都没见到才算没对上(按打开次数,12-05 定)。 */
  | 'not-shown'
  /** 没对上:原插件换版后这条指的东西没了。只停这一条(必需的那条没对上才停整个拓展)。 */
  | 'mismatch'
  /** 没法自动检查(样式):继续跑,提醒看一眼。 */
  | 'unchecked'
  /** 数据格式变了 · 等你确认:读过的字段在新版里没了或换了类型。(留位:第 2 期第 2 步把它判在拓展整体上 —— dataCheck.ts,
   *  挂接表里不写这一种,读 JSON 的闸在 data.read 那一刻。) */
  | 'data-changed'
  /** 这一条连续出错,被宿主停了。 */
  | 'faulted'
  /** 拓展整体停着(原插件关着 / 等你确认 / 只跑原版),这条跟着停。 */
  | 'paused'

/**
 * 一个拓展整体此刻的状态(方案 4.4「每一种没在跑都有一句话」+ 4.5 体检的状态表)。第 2 期第 1 步起由 state.ts 的
 * `deriveAddonState` 按一张优先级表算(那里写着先后和理由),设置页、提示、体检的信、上次体检的记录都读它。
 * 在跑的:'running' / 'partial' / 'waiting' / 'not-shown' / 'unchecked' / 'data-changed'。'confirm' 只用于深改的整体状态。'merged' 第 3 期 C5 起计算。
 */
export type AddonState =
  /** 读不到拓展或原插件的声明、或判断要用的记录:当「不知道」,不启用、不改记录。 */
  | 'unreadable'
  /** 门禁挡下:不兼容(接口版本 / 应用版本)或清单有问题(extends 写错、带引擎那一半、入口读不了)。 */
  | 'blocked'
  /** 用户自己关了。 */
  | 'off'
  /** 原插件开着「只跑原版」。 */
  | 'original-only'
  /** 连续出错被停(熔断,60 秒内 3 次):要用户点「重新启用」。 */
  | 'faulted'
  /** 这次装载 setup 出错(加载失败)。 */
  | 'failed'
  /** The author of a base plugin disabled add-ons in its manifest. */
  | 'author-closed'
  /** 原插件版本太低(低于 extends.minVersion)。 */
  | 'base-too-old'
  /** 原插件没装。 */
  | 'base-missing'
  /** 等〈那个插件〉装上(第 2 期第 5 步,适配拓展):叠的两个插件少装了一个、另一个装着。不算出错、不进出错计数、不发通知;
   *  装上就照常起来。两个都没装才是 'base-missing'。 */
  | 'base-waiting'
  /** 原插件(或别的前置)没在跑,拓展跟着停。 */
  | 'base-off'
  /** 已暂停 · 样例没过(第 2 期第 4 步):原插件换版后拓展自带的样例没过;要用户点「仍然启用」。 */
  | 'sample-failed'
  /** 正在核对样例(第 2 期第 4 步):原插件换了版,拓展自带的样例跑完之前先不启用。 */
  | 'sample-checking'
  /** 已暂停 · 没对上:必需的那条没对上。 */
  | 'mismatch'
  /** 少一处:标了可有可无的那几条没对上,其余照跑。 */
  | 'partial'
  /** 等它登记:命令挂接指的命令原插件这次还没登记(运行中才登记的那种),不算错。 */
  | 'waiting'
  /** 还没出现:界面锚点指的位置这次还没画出来,不算错。 */
  | 'not-shown'
  /** 没法自动检查(样式):继续跑。 */
  | 'unchecked'
  /** 照常。 */
  | 'running'
  /** 数据格式变了 · 等你确认(第 2 期第 2 步):只停它读原插件 JSON 的那几条,别的照跑;用户点「仍然启用」放行。 */
  | 'data-changed'
  /** 已暂停 · 等你确认深改。 */
  | 'confirm'
  /** 已并入原版(第 3 期 C5,absorbs.ts):原插件这一版声明已含这个拓展、本机这份没改过,宿主停着它(不卸载、不拨用户的开关)。 */
  | 'merged'

/** 「目标还在不在」的核对结果(presence.ts)。'unknown' = 这一种没法在此刻判断(界面锚点要等视图画出来)。 */
export type AddonPresence = 'present' | 'absent' | 'not-yet' | 'unknown'

/** 挂接指向原插件的哪里。名字一律用原插件自己的短名(命令 `export`、信号 `activity:review`),宿主负责对到运行时的全名。 */
export interface AddonHookTarget {
  /** 命令 id / 信号名 / 数据位置 / 视图 id / 菜单里认得出的那段文字 / 样式文件名 —— 按种类读。 */
  name: string
  /** 界面锚点:视图根里的 CSS 选择器(`:scope` = 视图根)。 */
  selector?: string
  pointKind?: import('@amadeus-shared/ipc').PluginExtensionPoint['kind']
}

/** 登记一条挂接时交给挂接表的东西(状态、id、哪一次装载由表补)。 */
export interface AddonHookInput {
  /** 拓展的运行身份(商店装的是 market-<UUID>)。 */
  addonId: string
  /** 原插件的运行身份(extends.id 已按别名表对到运行时的全名)。 */
  baseId: string
  kind: AddonHookKind
  target: AddonHookTarget
  /** 拓展自己给的名字(view.insert 的 `{ id }`、菜单项 id),详情页「它碰了什么」用。 */
  label?: string
  /** 命令前后步骤或接管在 Agent 调用时也生效。 */
  agent?: boolean
  /** 可有可无:没对上时只跳过这一条(4.5「少一处」),不停整个拓展。代码那扇门:各成员的 `{ optional: true }`
   *  (命令前后 / 改样子、听事、界面锚点、菜单);清单那扇门:manifest `overlay.commands.<id>.optional: true`。 */
  optional?: boolean
}

/** 挂接表里的一条。 */
export interface AddonHookRecord extends AddonHookInput {
  /** 宿主分配,本次运行内唯一。 */
  readonly id: string
  /** 登记它的那一次装载(拓展那本账的 generation):迟到的回调按它作废。 */
  readonly generation: number
  status: AddonHookStatus
}

export type AddonPointHook = AddonHookRecord & { kind: 'point' }
export type AddonReplaceHook = AddonHookRecord & { kind: 'replace' }

export interface AddonPointMenuItem {
  id: string
  label: import('../types').PluginText
  icon?: string
  run(subject: unknown): void | Promise<void>
}

export type AddonPointContribution = Element | ((subject: unknown) => Element) | AddonPointMenuItem | { id: string; value: unknown }

export interface AddonPoint {
  /** Pass a new element or factory for a mount, a menu item for a menu, or { id, value } for a collection. */
  add(item: AddonPointContribution, opts?: { id?: string; optional?: boolean }): () => void
  read<T = unknown>(): Promise<Readonly<{ version: number; data: T }>>
}

export interface AddonPointMembers {
  point(name: string): AddonPoint
}

export interface AddonReplaceMembers {
  /** 登记清单 uses.replace 里的命令，返回撤销函数。只有用户选中的拓展可以接管。 */
  replace(commandId: string, step: AddonReplaceStep, opts?: AddonCommandStepOptions): () => void
}

/** 挂接表的变化(订阅者据此重算:命令表重新同步、详情页刷新、体检)。 */
export interface AddonHookChange {
  type: 'add' | 'remove' | 'status'
  hook: AddonHookRecord
}

/** `ctx.base` 自己是谁。 */
export interface AddonBaseInfo {
  /** 原插件的运行身份(商店装的是 market-<UUID>)。 */
  readonly id: string
  /** 原插件的包名(manifest id),即拓展 manifest 里 `extends.id` 写的那个。 */
  readonly packageId: string
  /** 原插件此刻装着的版本。 */
  readonly version: string
}

/**
 * 拓展拿到的 `ctx.base`(只有拓展的 ctx 上有,而且只在「插件拓展」开着的桌面上)。每次调用都落成挂接表里的一条,
 * 都返回撤销函数;拓展停用时宿主一并撤。还没轮到的那几步,成员调用会抛「还没实现」(code `addon-not-implemented`)。
 */
export interface PluginAddonBase extends AddonBaseInfo, AddonPointMembers, AddonCommandsMembers, AddonSignalsMembers, AddonDataMembers, AddonViewMembers, AddonMenuMembers {
  readonly ui?: never
}

export interface BuiltinAddonBase extends AddonBaseInfo {
  readonly ui: import('./builtinUi').BuiltinUi
}

export type AddonBase = PluginAddonBase | BuiltinAddonBase

/** `ctx.bases`:extends 里每个原插件一份门面,按 extends 里写的包名索引(第 2 期第 5 步)。 */
export type AddonBases = Readonly<Record<string, AddonBase>>

/** 各门面工厂拿到的环境(context.ts 组装)。 */
export interface AddonFacadeEnv {
  addonId: string
  base: AddonBaseInfo & { readonly replaceCommands?: readonly string[]; readonly previousPoints?: readonly import('@amadeus-shared/ipc').PluginExtensionPoint[] }
  /** 按原插件分开记的记录用哪把 key(数据格式的基线 / 放行、读过的字段):单原插件 = 拓展的运行身份;适配拓展 =
   *  `<拓展>~<原插件运行身份>`(adapter.ts addonPairKey)。没给 = addonId。 */
  recordKey?: string
  /** 拓展这一次装载那本账(登记的挂接记在上面,停用时一并撤)。 */
  scope: import('../effectScope').EffectScope
}

/** 还没实现的成员抛这个(第 2–4 步各自把自己那几个换成真的)。 */
export class AddonNotImplementedError extends Error {
  readonly code = 'addon-not-implemented'
  constructor(member: string) {
    super(`ctx.base.${member} is not available`)
    this.name = 'AddonNotImplementedError'
  }
}
