/**
 * 个人这边的商业版归谁(主进程 electron/businessPlace.ts 判定),渲染层照着收起或还回:
 *   · 它的 Space 不登记(userSpaces.tsx)、命令不进命令表(pluginCommandBridge.ts);
 *   · 它的提醒不弹,由组织的 Unit 发(pluginStore.ts 的 notify)。还不确定那边接没接上时先压着,没接上就补弹。
 *
 * 插件照常装着、跑着:在这台电脑上托管的 Agent 靠它续着。也不写任何设置,归属一变就还回来。
 * 没有这座桥的宿主(网页、手机)和没有组织的人永远是 here。
 */
import { create } from 'zustand'
import { useSpaceStore, useWorkspace, WINDOW_SPACE_ID } from '@lcl/engine'
import { setPluginNoticeGate, usePluginStore } from '@amadeus/plugins/pluginStore'
import { pluginDependencyIndex } from '../../../tangu-agent/src/contracts/pluginAliases'
import type { BusinessPlace } from '../../shared/localUnits'
import { pluginSpaceOwner } from './stores/spaceProgress'

/** 商业版的包名。装进来的 id 不一定是它:商店装的是 `market-<条目 id>`,按包名认(pluginDependencyIndex)。 */
export const BUSINESS_PACKAGE_ID = 'forsion-business'
export const businessPlugin = (plugins = usePluginStore.getState().plugins) => pluginDependencyIndex(plugins).get(BUSINESS_PACKAGE_ID)
const isBusiness = (pluginId: string): boolean => businessPlugin()?.id === pluginId

/** aside = 这个窗口里该收起。正看着它的 Space 时先不收,离开了再收。 */
export const useBusinessPlace = create<BusinessPlace & { aside: boolean }>(() => ({ state: 'here', unitIds: [], aside: false }))
/** 因为归了组织那边而没登记的 Space。 */
export const asideSpaces = new Set<string>()
export const pluginSetAside = (pluginId: string): boolean => useBusinessPlace.getState().aside && isBusiness(pluginId)

const HELD_MAX = 50
let held: Array<() => void> = []
/** 这条提醒现在能不能弹;不能 = 收下(压着或丢掉),调用方不用再管。 */
export function businessNoticeMayShow(pluginId: string, send: () => void): boolean {
  const { state, aside } = useBusinessPlace.getState()
  if (!aside || !isBusiness(pluginId)) return true
  const ws = useWorkspace.getState() as { getActiveLeaf?: () => { type: string } | null }
  if (ws.getActiveLeaf?.()?.type.startsWith(`plugin:${pluginId}:`)) return true // 它的页面开在别的 Space 里:那多半是操作的回执
  if (state === 'waiting') held = [...held.slice(1 - HELD_MAX), send]
  return false
}

const looking = (): boolean => { const owner = pluginSpaceOwner.get(useSpaceStore.getState().activeSpaceId); return !!owner && isBusiness(owner) }
export function applyBusinessPlace(place: BusinessPlace): void {
  useBusinessPlace.setState({ ...place, aside: place.state !== 'here' && !WINDOW_SPACE_ID && !looking() })
  if (place.state === 'waiting') return
  const due = place.state === 'here' ? held : []
  held = []
  for (const send of due) send()
}

/** 问到第一个答案;装载 Space 之前等它,免得入口闪一下。 */
export const businessPlaceKnown: Promise<void> = (async () => {
  const api = typeof window === 'undefined' ? undefined : window.tangu?.localUnits
  if (!api?.businessPlace) return
  setPluginNoticeGate(businessNoticeMayShow)
  api.onBusinessPlace(applyBusinessPlace)
  useSpaceStore.subscribe((s, p) => {
    const cur = useBusinessPlace.getState()
    if (s.activeSpaceId !== p.activeSpaceId && cur.state !== 'here' && !cur.aside) applyBusinessPlace(cur)
  })
  try { applyBusinessPlace(await api.businessPlace()) } catch { /* 问不到:照常显示 */ }
})()
