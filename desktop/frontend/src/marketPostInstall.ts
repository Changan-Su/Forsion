/**
 * 市场装完的收尾,市场与插件引导卡「推荐安装」共用 —— 两处各写一份时,引导卡漏掉了捆绑包的引擎重扫(Codex 评审)。
 * 市场 / 设置是独立浮窗:这里的热重载只刷得动本窗,所以每一类都同时通知其余窗口(announce / requestMainAction)。
 */
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '@amadeus/plugins/types'
import { useApp } from './stores/appStore'
import { useTheme } from './stores/themeStore'
import { loadUserSpaces } from './userSpaces'
import { announceExtensionsChanged, installAmadeusPlugins, reloadPluginsAndAnnounce } from './amadeusPlugins'
import { rescanPlugins } from './services/backendService'
import { homeTarget } from './services/engine/targets'

/** restart = 引擎里还跑着旧代码 / 新路由挂不上,重启后端才完整生效;fresh = 新装上的 Forsion 插件(调用方做引导检查)。 */
export async function afterMarketInstall(
  type: string, res: { id?: string } | undefined, wasInstalled: boolean, say: (text: string, error?: boolean) => void,
): Promise<{ restart: boolean; fresh: AmadeusPlugin[] }> {
  const none = { restart: false, fresh: [] as AmadeusPlugin[] }
  if (type === 'plugin') {
    const restart = await useApp.getState().onPluginInstalled(say, wasInstalled)
    announceExtensionsChanged('plugin-runtime')
    return { restart, fresh: [] }
  }
  if (type === 'space') { await loadUserSpaces(); announceExtensionsChanged('space'); return none }
  if (type === 'theme') { await useTheme.getState().reloadThemes(); announceExtensionsChanged('theme'); return none }
  if (type === 'skill' || type === 'agent') { window.tangu?.requestMainAction?.(type === 'skill' ? 'skills-changed' : 'agents-changed'); return none }
  if (type !== 'amadeus-plugin' || !window.amadeus) return none
  installAmadeusPlugins()
  const { before, after, fresh } = await reloadPluginsAndAnnounce({ also: res?.id ? [res.id] : [] })
  // 停用状态下卸载时停用记录留着(恢复要原样);从商店重装 = 要用它,打开
  for (const p of fresh) if (usePluginStore.getState().disabledIds.includes(p.id)) usePluginStore.getState().enable(p.id)
  // 拓展带自己的工具和技能(第 5 期第 7 步,「拓展的工具和技能」开着时装载器才标 addonEngineHalf):引擎只在宿主点名后才装这一半,
  // 不走下面普通捆绑包那条「重扫 + 也许要重启」—— 和沙箱「安装到我的 Forsion」同一条:主窗口先让引擎重扫、再强制点名
  // (广播带 addonEngine;本窗就是主窗时广播回不到自己,这里直接排,不是主窗时 addonEngineReinstalled 什么都不做)。
  // 装之前带、装之后不带(新版去掉了)也走这条,让引擎撤掉旧的。
  const addonEngine = [before, after].some((list) => !!list.find((p) => p.id === res?.id)?.addonEngineHalf)
  if (addonEngine && res?.id) {
    announceExtensionsChanged('amadeus-plugin', [res.id], undefined, { addonEngine: true })
    void import('./amadeus/plugins/addons/engineHalf').then((m) => m.addonEngineReinstalled())
    await loadUserSpaces()
    return { restart: false, fresh }
  }
  const engineOf = (list: AmadeusPlugin[]): string[] => list.find((p) => p.id === res?.id)?.bundle?.enginePlugins ?? []
  const had = engineOf(before), has = engineOf(after)
  // 捆绑包内嵌引擎插件:新的靠重扫即时生效;装之前就有的(升级 / 重装 / 这一版删掉了)旧代码还在引擎里,要重启。
  const restart = had.length || has.length ? await useApp.getState().onPluginInstalled(say, had.length > 0) : false
  if (had.length || has.length) announceExtensionsChanged('plugin-runtime')
  // 捆绑包里的 Agent:引擎只在启动或重扫时播种,并给 Agent 技能做指纹自愈(用户没改过的副本跟着包更新)。
  // 上面只在带引擎插件时才重扫 —— 只带 agents/ 的包(青鸟)装上或升级后,Agent 一直跑旧技能脚本到下次重启(11-09 实翻:
  // 2.4.0 的下载修复整版没生效)。这里补一次静默重扫;失败不拦安装,重启照样会自愈。
  const agentsOf = (list: AmadeusPlugin[]): string[] => list.find((p) => p.id === res?.id)?.bundle?.agents ?? []
  if (!had.length && !has.length && (agentsOf(before).length || agentsOf(after).length)) {
    await rescanPlugins(homeTarget()).catch((e) => console.warn('[market] 捆绑包 Agent 重扫失败(重启后自愈)', e))
  }
  await loadUserSpaces()
  return { restart, fresh }
}

/** 只有本机托管的引擎重启得了;外接 / 别的设备的引擎给了按钮也是空按。 */
export const canRestartBackend = (): boolean => !!window.tangu?.backendRestart && useApp.getState().desktopConfig?.mode === 'managed'

/** backend:restart = 先停再拉起;回到 ready 才算成功。 */
export async function restartBackend(): Promise<boolean> {
  const st = await window.tangu?.backendRestart?.().catch(() => null)
  return st?.state === 'ready'
}
