/**
 * `ctx.base.commands`:接在原插件的命令上(方案 4.3「接在命令上的动作,语义写死」)。第 2 步实现;第 1 步只定形状与调用点。
 *
 * 合成发生在派发的那一刻:命令登记进 store 之前包一层(`wrapCommandEntry`,宿主 registerCommand 处唯一调用点),
 * 六个入口(命令面板 / 快捷键 / Ribbon / 手机「⋯」、设置详情页、Agent 调用、编码工作室发布、沙箱 / 台架)读的都是
 * 登记时存下的那个函数,所以不逐个改入口。拓展开、关、出错只是挂接表多一条少一条,下一次派发按新的合成;
 * 原插件的 setup 不重跑。
 *
 * 改标题、换默认键、隐藏不走派发,走命令桥写命令表那条路(`commandRows` + `onCommandRowsChanged`,
 * pluginCommandBridge.ts 里的调用点)。
 */
import type { CommandContribution, PluginText } from '../types'
import { addonHooks } from './hookTable'
import { AddonNotImplementedError, type AddonFacadeEnv, type AddonHookRecord, type AddonPresence } from './types'

/** 前面问一句。返回 `false`(或 resolve 成 false)= 取消这一次,后面接的那些也不跑;其它情况原动作照跑。
 *  出错 / 超过 5 秒没回(没在等宿主确认框)按没装处理:原动作照跑一次,记一次错。 */
export type AddonBeforeStep = (args: Record<string, unknown> | undefined) => boolean | void | Promise<boolean | void>
/** 后面接一步:只在原动作成功做完之后跑,拿到原动作的回执;出错不影响原动作已经做完的结果和回给调用方的回执。 */
export type AddonAfterStep = (args: Record<string, unknown> | undefined, receipt: unknown) => void | Promise<void>

export interface AddonCommandStepOptions {
  /** Agent 调用这条命令时也跑这一步(缺省只在人点的时候跑:原作者同意 Agent 调原命令,不等于同意拓展那一步)。 */
  agent?: boolean
  /** 可有可无:这条命令在新版里没了,只跳过这一条,不停整个拓展。 */
  optional?: boolean
}

/** 改命令的样子(不写代码的那一扇门也落成这个)。快捷键:用户自己设过的键永远优先,这里改的只是默认键;`null` = 去掉默认键。 */
export interface AddonCommandOverlay {
  title?: PluginText
  hotkey?: string | null
  hidden?: boolean
}

export interface AddonCommandsApi {
  /** 在原插件命令 `commandId`(原插件自己的短名)前面问一句。返回撤销函数。 */
  before(commandId: string, step: AddonBeforeStep, opts?: AddonCommandStepOptions): () => void
  /** 在原插件命令 `commandId` 后面接一步。返回撤销函数。 */
  after(commandId: string, step: AddonAfterStep, opts?: AddonCommandStepOptions): () => void
  /** 改标题 / 默认键 / 隐藏。返回撤销函数(撤了之后那条命令和装拓展之前逐项相同)。 */
  overlay(commandId: string, patch: AddonCommandOverlay): () => void
}

export interface AddonCommandsMembers {
  commands: AddonCommandsApi
}

export function createCommandsMembers(_env: AddonFacadeEnv): AddonCommandsMembers {
  return {
    commands: {
      before: () => { throw new AddonNotImplementedError('commands.before') },
      after: () => { throw new AddonNotImplementedError('commands.after') },
      overlay: () => { throw new AddonNotImplementedError('commands.overlay') },
    },
  }
}

/** 这一次派发是谁发起的:人(面板 / 快捷键 / Ribbon / 按钮)还是 Agent(`invoke.run`,或没给 `invoke.run` 时的回落)。 */
export type CommandDispatchSource = 'human' | 'agent'

/** Agent 回落派发的深度:`agentCommands.ts` 里「声明了 invoke 却没给 invoke.run → 调 `run(args)`」那一行经
 *  host.ts `addonAgentFallback` 包住,包装过的 `run` 被同步调到的那一刻读它,认出这次是 Agent。 */
let agentFallbackDepth = 0

/** 在「Agent 回落」标记下同步调 `fn`(返回值原样,promise 也原样交回,不等)。 */
export function asAgentDispatch<R>(fn: () => R): R {
  agentFallbackDepth++
  try { return fn() } finally { agentFallbackDepth-- }
}

/** 派发那一刻的合成(第 2 步实现「前面问一句 → 原动作最多一次 → 后面接一步」)。现在:原样调原动作,返回值、同步与否都不变。 */
export function composeCommandRun<A extends Record<string, unknown> | undefined, R>(
  _pluginId: string, _commandId: string, _source: CommandDispatchSource,
  original: (args: A) => R, args: A,
): R {
  return original(args)
}

/**
 * 命令登记进 store 之前那一处调用点(开关开着时才走到这里,host.ts 管开关):只换 `run` 和 `invoke.run` 两个字段的值,
 * 不加新字段、不补字段(12-05 Codex 评审:补一个 `invoke.run` 会让 Agent 回落改走显式那条 —— 没给参数时收到 `{}` 而不是
 * `undefined`,本来被丢掉的返回值变成 Agent 回执)。调用时的 `this` 原样转给原函数。
 * 人和 Agent 的区分:`invoke.run` 只有 Agent 调;`run` 平时是人,在 `asAgentDispatch` 里被调到时是 Agent。
 */
export function wrapCommandEntry<T extends CommandContribution>(pluginId: string, command: T): T {
  const run = command.run
  const wrapped: T = {
    ...command,
    run(this: unknown, args?: Record<string, unknown>) {
      return composeCommandRun(pluginId, command.id, agentFallbackDepth > 0 ? 'agent' : 'human', (a) => run.call(this, a), args)
    },
  }
  const invoke = command.invoke
  const agentRun = invoke?.run
  if (invoke && agentRun) {
    wrapped.invoke = {
      ...invoke,
      run(this: unknown, args: Record<string, unknown>) {
        return composeCommandRun(pluginId, command.id, 'agent', (a) => agentRun.call(this, a), args)
      },
    }
  }
  return wrapped
}

/** 命令桥写命令表之前那一处调用点:按挂接表套上改标题 / 换键 / 隐藏(第 2 步实现)。
 *  约定:表没变时必须原样返回同一批对象(桥按 `item` 引用判「没变就不碰命令表」),现在恒原样返回。 */
export function commandRows<T extends { pluginId: string; item: CommandContribution }>(rows: readonly T[]): readonly T[] {
  return rows
}

/** 挂接表里改命令样子的那几条变了 → 叫命令桥重新同步。返回退订。 */
export function onCommandRowsChanged(resync: () => void): () => void {
  return addonHooks.subscribe((change) => { if (change.hook.kind === 'command-overlay') resync() })
}

/** 「命令还在不在」:原插件此刻登记着这条命令吗。没登记 = 还没出现(运行中才登记的命令先不算错,方案 4.5「等它登记」)。 */
export function checkCommandTarget(hook: AddonHookRecord, commands: readonly { pluginId: string; item: { id: string } }[]): AddonPresence {
  return commands.some((o) => o.pluginId === hook.baseId && o.item.id === hook.target.name) ? 'present' : 'not-yet'
}
