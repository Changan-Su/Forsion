/**
 * 宿主里各调用点的入口(插件拓展第 1 期第 1 步)。每个调用点在宿主源码里只有一行,转到这里。
 *
 * ⚠️ 不变式:「插件拓展」开关关着时,这里的每个函数**原样返回传进来的那个东西**(同一个对象、同一个函数),什么都不登记、
 * 不订阅 —— 对现有插件零影响。addons.test.ts 钉着:关着时登记进 store 的命令就是插件交来的那个对象,ctx.app.writeFile /
 * ctx.saveData 等是不加这一层时的同一个引用。开关在本次启动内不变(flag.ts),所以开着时包过的、关着时没包的不会混在一起。
 *
 *   调用点                                   入口
 *   registerCommand 存进 store 之前          addonCommandEntry
 *   ctx 建好后、register 活性闸之前           addonContextBuilt
 *   ctx.app.writeFile                        addonAppWrite
 *   插件视图要画之前 / 卸下                    addonViewMounted(返回卸下时调的函数)
 *   插件开的右键菜单打开那一刻                 addonMenuOpen
 *   命令桥写命令表之前 / 跟着挂接表重新同步     addonCommandRows / onAddonCommandRowsChanged
 *   Agent 调用回落到 run(args) 那一行          addonAgentFallback(agentCommands.ts;12-05 评审后加:
 *                                            不给命令补 invoke.run,改在回落处标出这次是 Agent)
 *   新建标签页按插件把视图归到 Space 格子     addonLauncherGroupOf(views/NewTabView.tsx;第 4 步加:
 *                                            拓展自己加的视图归到原插件名下)
 *
 * 第 5 步(设置页、熔断、体检)只加了两个入口,上面这些没动:
 *   pluginStore 创建时交出读 store / 对齐的那一面   attachAddonHost(只存引用;关着时永远用不到)
 *   desiredIds 判「这一刻该不该跑」               addonHeld(关着:false —— 宿主替用户停住拓展只在开着时有)
 *
 * 第 5 期第 3 步(拓展带自己的工具和技能,engineHalf.ts)加两个:
 *   pluginStore 创建时交出点名要用的那一面         attachAddonEngine(只存引用)
 *   对齐之后 / 引擎就绪边沿                        addonEngineSync(开关关着:最多发一次空名单清掉上次留下的)
 * 第 6 步(升级体检补上引擎那一半,engineTools.ts)不加入口:attachAddonEngine 顺带交出问原插件工具名的那一面。
 */
import { isForsionAddon } from '../../../../../shared/builtinAddon'
import type { EffectScope } from '../effectScope'
import type { AmadeusPlugin, CommandContribution, PluginContext } from '../types'
import type { PluginMenuEntry } from '../contextMenuSurface'
import { addonPointsEnabled, addonsEnabled } from './flag'
import { asAgentDispatch, commandRows, noteCommandScope, onCommandRowsChanged, registerManifestOverlay, wrapCommandEntry } from './commands'
import { priorPoints } from './surface'
import { decorateAddonContext } from './context'
import { addonPairKey, resolveAddonBases } from './adapter'
import { addonClosedByAuthor, addonHoldReason, addonStatus, attachAddonStoreHost, basesOfAddon, startAddonControl, subscribeAddonControl, type AddonStoreHost } from './control'
import { addonEngineFolders, attachAddonEngineHost, scheduleAddonEngineSync, type AddonEngineCandidate, type AddonEngineHost } from './engineHalf'
import { attachAddonBaseToolsDeps } from './engineTools'
import { addonHooks } from './hookTable'
import { menuOpen } from './menu'
import { createExtensionApi, pointViewMounted, type PointMenu } from './points'
import { tapAppWrite, tapBaseContext } from './signals'
import { viewGroupOf, viewMounted } from './view'

const NOOP = (): void => {}
const inertRegistration = () => NOOP
const inertExtensions = Object.freeze({ mount: inertRegistration, collection: inertRegistration, data: inertRegistration })

/** registerCommand 存进 store 之前。关着:原样返回 `command`(同一个对象)。 */
export function addonCommandEntry<T extends CommandContribution>(pluginId: string, command: T): T {
  return addonsEnabled() ? wrapCommandEntry(pluginId, command) : command
}

/**
 * ctx 建好后、register 活性闸循环之前。**每个**插件都过(原插件先起,它那一侧的信号要在那一刻接出来);
 * 是拓展的(带 extends、不在门禁外)再装上 `ctx.base` / `ctx.bases`、收走 `account.request`。关着:什么都不做。
 * `plugins` = 此刻的插件表(按别名表把 extends.id 对到原插件的运行身份)。
 */
export function addonContextBuilt(pluginId: string, ctx: PluginContext, scope: EffectScope, plugins: readonly AmadeusPlugin[]): void {
  if (!addonsEnabled()) return
  noteCommandScope(pluginId, scope) // 命令:登记这条命令的那次装载还在不在(第 2 步)
  tapBaseContext(pluginId, ctx, scope)
  const self = plugins.find((p) => p.id === pluginId)
  if (!self || self.blocked) return
  if (!self.extends?.length) {
    ctx.ext = addonPointsEnabled() ? createExtensionApi(self, scope) : inertExtensions
    return
  }
  // 每个原插件一份门面(适配拓展两份,第 2 期第 5 步;两边都装着、都在跑它才起得来,这里按别名表对到运行身份)
  const bases = resolveAddonBases(self, plugins).map(({ ext, base }) => ({
    id: base?.id ?? ext.id, packageId: ext.id, version: base?.version ?? '', replaceCommands: ext.uses?.replace,
    previousPoints: base && !base.dev && !(self.dev && self.shadowsInstalled) && addonPointsEnabled() ? priorPoints(addonPairKey(self, base.id), base.id, self.version, self.addonDigest) : undefined,
  }))
  decorateAddonContext(ctx, pluginId, bases, scope)
  // 不写代码的改动(manifest overlay.commands,第 2 步):只有单原插件的拓展有(适配拓展写了 overlay 在门禁就拒了)
  if (bases.length === 1) registerManifestOverlay(pluginId, bases[0].id, self.overlay, scope)
}

/** ctx.app.writeFile / writeFileScoped。关着:原样返回 `write`。 */
export function addonAppWrite<F extends (path: string, text: string, ...rest: never[]) => Promise<unknown>>(pluginId: string, write: F): F {
  return addonsEnabled() ? tapAppWrite(pluginId, write) : write
}

/** 插件视图要画之前;返回视图卸下时调的函数。关着(或不是插件的视图):返回空操作,什么都不挂。 */
export function addonViewMounted(pluginId: string | undefined, viewId: string, root: HTMLElement): () => void {
  if (!pluginId || !addonsEnabled()) return NOOP
  const detach = viewMounted(pluginId, viewId, root)
  if (!addonPointsEnabled()) return detach
  const detachPoints = pointViewMounted(pluginId, viewId, root)
  return () => { detachPoints(); detach() }
}

/** 新建标签页把插件视图按插件归到 Space 格子里:拓展自己加的视图归到原插件名下。关着:返回 undefined(按插件自己的 id 归,
 *  launcherTiles 原样)。 */
export function addonLauncherGroupOf(plugins: readonly AmadeusPlugin[]): ((pluginId: string) => string) | undefined {
  return addonsEnabled() ? viewGroupOf(plugins) : undefined
}

/** 右键菜单打开那一刻。只管插件开的(`owner` 有值);关着或宿主自己开的:`open(items)` 原样打开。 */
export function addonMenuOpen<H>(owner: string | undefined, items: readonly PluginMenuEntry[], open: (items: readonly PluginMenuEntry[]) => H, point?: PointMenu, signal?: AbortSignal): H {
  return owner && addonsEnabled() ? menuOpen(owner, items, open, point, signal) : open(items)
}

/** 命令桥写命令表之前(改标题 / 换键 / 隐藏)。关着:原样返回 `rows`。 */
export function addonCommandRows<T extends { pluginId: string; item: CommandContribution }>(rows: readonly T[]): readonly T[] {
  return addonsEnabled() ? commandRows(rows) : rows
}

/** 挂接表里改命令样子的那几条变了 → 命令桥重新同步。关着:不订阅,返回空操作。 */
export function onAddonCommandRowsChanged(resync: () => void): () => void {
  return addonsEnabled() ? onCommandRowsChanged(resync) : NOOP
}

/** agentCommands.ts:命令声明了 invoke 却没给 invoke.run,Agent 调用回落到 `run(args)` 那一行。开着:同步标出这次是 Agent
 *  (包装过的 run 被调到时读),返回值原样;关着:就是 `fn()`。 */
export function addonAgentFallback<R>(fn: () => R): R {
  return addonsEnabled() ? asAgentDispatch(fn) : fn()
}

/** pluginStore 创建时交出读 store / 对齐 / 发通知的那一面(第 5 步)。只存引用,不订阅、不读写存储:开关关着时永远用不到。 */
export function attachAddonHost(host: AddonStoreHost): void {
  attachAddonStoreHost(host)
}

/** desiredIds:这个拓展此刻被宿主停住了吗(熔断 / 原插件开着「只跑原版」)。停住不拨用户的开关。
 *  关着:false(什么都不读、不挂)。开着时第一次走到这里挂上熔断、体检和跨窗口同步(control.ts)。体检出错时仍遵守作者声明。 */
export function addonHeld(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): boolean {
  if (!addonsEnabled() || !p.extends?.length) return false
  try {
    startAddonControl()
    return addonHoldReason(p, plugins) !== null
  } catch (e) {
    console.error(`[amadeus] add-on hold check failed (${p.id})`, e)
    return isForsionAddon(p) || !!p.deep || !!p.deepProblem || addonClosedByAuthor(p, plugins)
  }
}

/** 拓展带自己的工具和技能(第 5 期第 3 步):pluginStore 交出点名要用的那一面。只存引用,不订阅、不发请求。
 *  候选 = 装载器报了 addonEngineHalf 的拓展;状态按 addonStatus 算,算不出来 = null(不点名、记「没装上」)。 */
export function attachAddonEngine(h: Omit<AddonEngineHost, 'candidates' | 'subscribe' | 'folders'> & {
  plugins(): readonly AmadeusPlugin[]
  /** 用户的开关(pluginWanted):顶层目录读不出来的拓展只按这个和停住记录判「明确不该跑」。 */
  wanted(p: AmadeusPlugin): boolean
  subscribe(listener: () => void): () => void
}): void {
  // 升级体检补上引擎那一半(第 6 步):原插件的工具名问同一个本机引擎;开关关着 / 不是主窗 / 外接引擎:不问
  attachAddonBaseToolsDeps({
    // 外接引擎的插件目录不是这一份:当开关关着(不问、汇总信不等)
    on: () => h.enabled() && h.isMain() && h.local(),
    target: async () => (h.local() ? h.target() : null),
    list: (t) => import('../../../services/backendService').then((m) => m.listPluginsOrNull(t)),
    tools: (t) => import('../../../services/backendService').then((m) => m.listToolNamesOrNull(t)),
  })
  attachAddonEngineHost({
    ...h,
    candidates: () => addonEngineCandidates(h.plugins(), h.wanted),
    folders: () => addonEngineFolders(h.plugins()),
    subscribe: (listener) => {
      const offStore = h.subscribe(listener)
      const offControl = subscribeAddonControl(listener)
      // 状态里的「少一处 / 等它登记 / 没对上」跟着挂点表变
      const offHooks = addonHooks.subscribe(() => listener())
      return () => { offStore(); offControl(); offHooks() }
    },
  })
}

/** 交给点名计划的拓展:装载器报了 addonEngineHalf 的(按 addonStatus 算状态),和顶层目录读不出来的(只判明确停了没有)。 */
export function addonEngineCandidates(all: readonly AmadeusPlugin[], wanted: (p: AmadeusPlugin) => boolean): AddonEngineCandidate[] {
  return all.flatMap((p): AddonEngineCandidate[] => p.addonEngineHalf ? [{ id: p.id, dir: p.dir, dev: p.dev, version: p.version, state: engineStateOf(p) }]
    : p.addonEngineHalfUnknown && !p.dev ? [{ id: p.id, dir: p.dir, version: p.version, state: null, halfUnknown: true, stopped: explicitlyStopped(p, all, wanted) }]
      : [])
}

/** 顶层目录读不出来的拓展(门禁照旧挡着,状态只会是 blocked):明确不该跑 = 用户关了它、只跑原版 / 停住 / 已并入、原插件被关掉。
 *  原插件不在表里(可能也是读不出来)不算。出错当不知道(不撤)。 */
function explicitlyStopped(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[], wanted: (p: AmadeusPlugin) => boolean): boolean {
  try {
    const hold = addonHoldReason(p, plugins)
    return !wanted(p) || hold === 'confirm' || hold === 'unreadable' || hold === 'original-only' || hold === 'author-closed' || hold === 'faulted' || hold === 'merged' || basesOfAddon(p, plugins).some((b) => !wanted(b))
  } catch (e) {
    console.error(`[amadeus] add-on stop check failed (${p.id})`, e)
    return false
  }
}

function engineStateOf(p: AmadeusPlugin): AddonStateValue | null {
  try {
    return addonStatus(p).state
  } catch (e) {
    console.error(`[amadeus] add-on state failed (${p.id})`, e)
    return null
  }
}
type AddonStateValue = ReturnType<typeof addonStatus>['state']

/** 对齐之后('change')/ 引擎就绪边沿('ready',引擎重启后名单是空的,一定重发):排一次点名。 */
export function addonEngineSync(why: 'change' | 'ready'): void {
  scheduleAddonEngineSync(why)
}
