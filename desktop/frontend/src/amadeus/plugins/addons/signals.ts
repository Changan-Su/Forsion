/**
 * `ctx.base.on`:听原插件告诉宿主的事(方案 4.2 第一圈)。第 3 步实现;第 1 步只定形状与调用点。
 *
 * 原插件每次调宿主接口,宿主都在场,所以不用作者另外发通知。只报**经过宿主**的调用,而且**做成了才报**;
 * 拓展要点名听哪一路(闪卡一轮复习按批记一次活动、每张卡记一次成就:不点名一轮会记几十笔)。
 *
 * 两处调用点(都在 host.ts 经开关转到这里):
 *  · ctx 建好后(`tapBaseContext`):**每个**插件的 ctx 都过一遍 —— 原插件先起,拓展后到,所以要在原插件起来那一刻
 *    就把它的 `saveData` / `activity.log` / `achievements.track` 换成「做成了顺手报一声」的版本(就地换成员,同 register 活性闸)。
 *  · `ctx.app.writeFile`(`tapAppWrite`):写文件那一路。
 */
import type { EffectScope } from '../effectScope'
import type { PluginContext } from '../types'
import { AddonNotImplementedError, type AddonFacadeEnv, type AddonHookRecord, type AddonPresence } from './types'

/** 听哪一路。 */
export type AddonSignalRoute =
  /** `ctx.activity.log(event, …)`;名字 = event(`activity:review`)。 */
  | 'activity'
  /** `ctx.achievements.track(id)`;名字 = 成就 id。 */
  | 'achievement'
  /** `ctx.saveData(…)` 落盘成功。 */
  | 'data'
  /** `ctx.app.writeFile(path, …)` 落盘成功;名字 = 库内路径。 */
  | 'file'

export interface AddonSignalEvent {
  route: AddonSignalRoute
  /** 活动名 / 成就 id / 文件路径;'data' 没有。 */
  name?: string
  /** 活动的 detail(宿主消毒后的那份)。 */
  detail?: Record<string, unknown>
  at: number
}

export interface AddonSignalsMembers {
  /** 听一路信号。`signal` = `'<路>'` 或 `'<路>:<名字>'`,如 `'activity:review'`、`'achievement'`、`'data'`、`'file'`。返回撤销函数。 */
  on(signal: string, listener: (event: AddonSignalEvent) => void, opts?: { optional?: boolean }): () => void
}

export function createSignalsMembers(_env: AddonFacadeEnv): AddonSignalsMembers {
  return {
    on: () => { throw new AddonNotImplementedError('on') },
  }
}

/** ctx 建好后那一处(每个插件都过):把原插件经宿主「做成了」的事接出来(第 3 步实现)。现在什么都不换。 */
export function tapBaseContext(_pluginId: string, _ctx: PluginContext, _scope: EffectScope): void {}

/** `ctx.app.writeFile` 那一处(第 3 步实现:落盘成功后报 'file')。约定:没有人听的时候原样返回同一个函数。现在恒原样返回。 */
export function tapAppWrite<F extends (path: string, text: string) => Promise<void>>(_pluginId: string, write: F): F {
  return write
}

/** 「信号还在不在」:活动名要在原插件 manifest `events` 里声明过才查得了;别的路换版前查不了。 */
export function checkSignalTarget(hook: AddonHookRecord, declaredEvents?: readonly { name: string }[]): AddonPresence {
  const [route, name] = hook.target.name.split(/:(.*)/s)
  if (route !== 'activity' || !name || !declaredEvents) return 'unknown'
  return declaredEvents.some((e) => e.name === name) ? 'present' : 'absent'
}
