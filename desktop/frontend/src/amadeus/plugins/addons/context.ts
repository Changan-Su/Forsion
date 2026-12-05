/**
 * 拓展的 ctx(方案 4.9「拓展只用自己的权限」):和普通插件一样,多一个 `ctx.base`,少一个 `ctx.account.request`。
 *
 * · `ctx.base`:按文件拼起来的门面(commands / signals / data / view / menu 各出一份成员),第 1 期第 1 步成员都是空壳。
 * · 账号:拓展的 ctx 缺省不带「用你的 Forsion 账号请求云端」(检查第 13 条;要用得在 manifest 里声明并由用户点头,以后的事)。
 *   登录状态、订阅、权益照旧给 —— 权益查询由宿主经原来那份请求代办,不经拓展手里这一份。叠在 Extend 上的拓展同样。
 */
import type { EffectScope } from '../effectScope'
import type { PluginAccount, PluginContext } from '../types'
import { createCommandsMembers, trackAddonConfirm } from './commands'
import { createDataMembers } from './data'
import { createMenuMembers } from './menu'
import { createSignalsMembers } from './signals'
import { createViewMembers } from './view'
import type { AddonBase, AddonBaseInfo, AddonFacadeEnv } from './types'

/** 拼一份 `ctx.base`。每个文件的工厂各管自己那几个成员,后面各步各改各的。 */
export function createAddonBase(env: AddonFacadeEnv): AddonBase {
  const info: AddonBaseInfo = env.base
  return Object.freeze({
    id: info.id,
    packageId: info.packageId,
    version: info.version,
    ...createCommandsMembers(env),
    ...createSignalsMembers(env),
    ...createDataMembers(env),
    ...createViewMembers(env),
    ...createMenuMembers(env),
  })
}

/** 拓展拿到的账号:原来那份去掉 `request`(新对象,不改原对象 —— 宿主自己的权益查询还要经原对象的 request)。 */
export function addonAccount(account: PluginAccount | undefined): PluginAccount | undefined {
  if (!account) return undefined
  const { request: _request, ...rest } = account
  return rest as PluginAccount
}

/** 给拓展的 ctx 装上 `ctx.base`、换掉账号。只在 ctx 建好之后、register 活性闸之前调一次。 */
export function decorateAddonContext(ctx: PluginContext, addonId: string, base: AddonBaseInfo, scope: EffectScope): void {
  ctx.base = createAddonBase({ addonId, base, scope })
  if (ctx.account) ctx.account = addonAccount(ctx.account)
  trackAddonConfirm(ctx, addonId) // 命令前面问一句:拓展开着宿主确认框时 5 秒钟停表(commands.ts)
}
