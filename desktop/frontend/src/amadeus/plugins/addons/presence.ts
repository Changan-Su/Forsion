/**
 * 每种挂接「目标还在不在」的核对入口(方案 4.5 体检)。第 5 步的最小体检在原插件换版 / 重起后逐条调 `checkHookTarget`,
 * 对不上的只停那一条。各种类的核对住在各自的文件里(第 2–4 步各改各的),这里只按种类分派。
 *
 * 缺省:命令 → 原插件此刻登记着没有(没登记 = 还没出现,不算错;原插件已落定(`settledBases`)还没登记 = 没了);
 * 点名的活动信号 → 这一版声明了或真记过 = 在,没声明、没记过、以前声明过 = 没了,其余判不了(见 signals.ts checkSignalTarget);
 * 数据、界面锚点、菜单 → 这一刻判不了('unknown');样式 → 没法自动检查('unknown',状态记 'unchecked')。
 */
import type { PluginExtensionPoint } from '@amadeus-shared/ipc'
import { pointRegistered, runtimePoints } from './points'
import { pointChange } from './surface'
import { checkCommandTarget } from './commands'
import { checkDataTarget } from './data'
import { checkMenuTarget } from './menu'
import { checkSignalTarget } from './signals'
import { checkViewTarget } from './view'
import type { AddonHookKind, AddonHookRecord, AddonPresence } from './types'

/** 核对时宿主给的一份快照(纯数据,不碰 store,方便测试和体检在任何时刻调)。 */
export interface AddonPresenceEnv {
  /** 此刻登记着的插件命令(store 的 commands 切片)。 */
  commands: readonly { pluginId: string; item: { id: string } }[]
  /** 原插件这一版 manifest 声明的活动事件。 */
  events?: readonly { name: string }[]
  /** 本机记录里以前见这个原插件声明过的活动名(12-05 补,可选):不给 = 不知道,没声明的活动名一律判不了('unknown')。 */
  declaredBefore?: readonly string[]
  /** 本机见过原插件**这一版**真的记成功过的活动名(12-05 补,可选):没声明也算在。 */
  loggedThisVersion?: readonly string[]
  /** 这次起来已经落定的原插件(运行身份;第 2 步加,可选):在里面的原插件此刻没登记的命令算「没了」('absent'),
   *  不在里面 / 不给 = 还没出现('not-yet',运行中才登记的命令先不算错)。第 5 步的体检在「这次启动结束」时给。 */
  settledBases?: readonly string[]
  points?: readonly PluginExtensionPoint[]
  priorPoint?(h: AddonHookRecord): PluginExtensionPoint | undefined
  pointsUnreadable?: boolean
}

export function checkPointTarget(h: AddonHookRecord, env: AddonPresenceEnv): AddonPresence {
  const { name, pointKind: kind } = h.target
  if (!kind || env.pointsUnreadable) return 'unknown'
  const before = env.priorPoint?.(h)
  const declared = env.points?.find(p => p.name === name)
  if (before?.kind === kind && env.points && pointChange(before, declared)) return 'absent'
  if (declared && declared.kind !== kind) return 'unknown'
  if (pointRegistered(h.baseId, name, kind)) return 'present'
  if (!declared || runtimePoints(h.baseId).some(p => p.name === name)) return 'unknown'
  if (kind === 'mount' || kind === 'menu' || !env.settledBases?.includes(h.baseId)) return 'not-yet'
  return 'absent'
}

type Check = (hook: AddonHookRecord, env: AddonPresenceEnv) => AddonPresence

const CHECKS: Record<AddonHookKind, Check> = {
  'command-before': (h, env) => checkCommandTarget(h, env.commands, !!env.settledBases?.includes(h.baseId)),
  'command-after': (h, env) => checkCommandTarget(h, env.commands, !!env.settledBases?.includes(h.baseId)),
  'command-overlay': (h, env) => checkCommandTarget(h, env.commands, !!env.settledBases?.includes(h.baseId)),
  signal: (h, env) => checkSignalTarget(h, env.events, env.declaredBefore, env.loggedThisVersion),
  'data-read': (h) => checkDataTarget(h),
  'view-insert': (h) => checkViewTarget(h),
  'view-on': (h) => checkViewTarget(h),
  'view-text': (h) => checkViewTarget(h),
  'menu-add': (h) => checkMenuTarget(h),
  style: () => 'unknown',
  point: checkPointTarget,
  replace: (h, env) => checkCommandTarget(h, env.commands, !!env.settledBases?.includes(h.baseId)),
}

/** 这一条挂接指的东西此刻还在不在。核对本身出错当 'unknown'(读不到 ≠ 没有)。 */
export function checkHookTarget(hook: AddonHookRecord, env: AddonPresenceEnv): AddonPresence {
  try {
    return CHECKS[hook.kind](hook, env)
  } catch (e) {
    console.error(`[amadeus] add-on hook check failed (${hook.id})`, e)
    return 'unknown'
  }
}
