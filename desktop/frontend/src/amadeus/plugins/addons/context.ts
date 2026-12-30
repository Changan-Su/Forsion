/**
 * 拓展的 ctx(方案 4.9「拓展只用自己的权限」):和普通插件一样,多一个 `ctx.base`(和 `ctx.bases`,第 2 期第 5 步),少一个 `ctx.account.request`。
 *
 * · `ctx.base`:按文件拼起来的门面(commands / signals / data / view / menu 各出一份成员),第 1 期第 1 步成员都是空壳。
 * · 账号:拓展的 ctx 缺省不带「用你的 Forsion 账号请求云端」(检查第 13 条;要用得在 manifest 里声明并由用户点头,以后的事)。
 *   登录状态、订阅、权益照旧给 —— 权益查询由宿主经原来那份请求代办,不经拓展手里这一份。叠在 Extend 上的拓展同样。
 */
import { FORSION_BASE_ID } from '../../../../../shared/builtinAddon'
import { createBuiltinUi } from './builtinUi'
import type { EffectScope } from '../effectScope'
import type { PluginAccount, PluginContext } from '../types'
import { createCommandsMembers, trackAddonConfirm } from './commands'
import { createDataMembers } from './data'
import { createMenuMembers } from './menu'
import { createSignalsMembers } from './signals'
import { createViewMembers } from './view'
import { createPointMembers } from './points'
import type { AddonBase, AddonBaseInfo, AddonFacadeEnv } from './types'
import { addonPairKey } from './adapter'
import { noteAdapterBases } from './cause'

/** 拼一份 `ctx.base`。每个文件的工厂各管自己那几个成员,后面各步各改各的。 */
export function createAddonBase(env: AddonFacadeEnv): AddonBase {
  const info: AddonBaseInfo = env.base
  if (info.id === FORSION_BASE_ID) {
    // The app has no plugin-owned files, commands or events to lend to an add-on.
    return Object.freeze({ id: info.id, packageId: info.packageId, version: info.version, ui: createBuiltinUi(env) })
  }
  return Object.freeze({
    id: info.id,
    packageId: info.packageId,
    version: info.version,
    ...createPointMembers(env),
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

/** 适配拓展(叠在两个插件上)的 `ctx.base`:碰任何成员都抛错,错里点名 `ctx.bases`(照单原插件的习惯写 `ctx.base.on(…)` 的,
 *  当场知道该改成哪一边)。`then` / `toJSON` / Symbol 回 undefined:被 await、序列化、打日志时不抛。 */
export const ADDON_USE_BASES_CODE = 'addon-use-bases'
function adapterBaseStub(ids: readonly string[]): AddonBase {
  const message = `this add-on extends two plugins (${ids.map((i) => `"${i}"`).join(' and ')}): use ${ids.map((i) => `ctx.bases["${i}"]`).join(' or ')} instead of ctx.base`
  return new Proxy(Object.freeze({}) as AddonBase, {
    get(_t, key) {
      if (typeof key === 'symbol' || key === 'then' || key === 'toJSON') return undefined
      throw Object.assign(new TypeError(message), { code: ADDON_USE_BASES_CODE })
    },
  })
}

/** 给拓展的 ctx 装上 `ctx.base` / `ctx.bases`、换掉账号。只在 ctx 建好之后、register 活性闸之前调一次。
 *  `bases`:extends 里的每个原插件(顺序同 extends)。只有一个:`ctx.base` 照旧,`ctx.bases[包名]` 是同一份;
 *  两个(适配拓展,第 2 期第 5 步):各一份门面在 `ctx.bases[包名]`,按原插件分开记的记录用 `<拓展>~<原插件>`,`ctx.base` 换成会抛错的那份。 */
export function decorateAddonContext(ctx: PluginContext, addonId: string, bases: AddonBaseInfo | readonly AddonBaseInfo[], scope: EffectScope): void {
  const list: readonly AddonBaseInfo[] = Array.isArray(bases) ? bases : [bases as AddonBaseInfo]
  const adapter = list.length > 1
  const facades: Record<string, AddonBase> = {}
  for (const base of list) {
    facades[base.packageId] = createAddonBase({ addonId, base, scope, ...(adapter ? { recordKey: addonPairKey({ id: addonId, extends: list.map((b) => ({ id: b.packageId })) }, base.id) } : {}) })
  }
  ctx.base = adapter ? adapterBaseStub(list.map((b) => b.packageId)) : facades[list[0].packageId]
  ctx.bases = Object.freeze(facades)
  if (adapter) noteAdapterBases(addonId, list.map((b) => b.id), scope)
  if (ctx.account) ctx.account = addonAccount(ctx.account)
  trackAddonConfirm(ctx, addonId) // 命令前面问一句:拓展开着宿主确认框时 5 秒钟停表(commands.ts)
}
