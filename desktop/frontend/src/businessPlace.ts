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
import { resolvePluginSpace } from './components/unitPanelModel'
import { pluginSpaceOwner } from './stores/spaceProgress'

/** 商业版的包名。装进来的 id 不一定是它:商店装的是 `market-<条目 id>`,按包名认(pluginDependencyIndex)。 */
export const BUSINESS_PACKAGE_ID = 'forsion-business'
export const businessPlugin = (plugins = usePluginStore.getState().plugins) => pluginDependencyIndex(plugins).get(BUSINESS_PACKAGE_ID)
/** 商业版自己带的那个 Space 的 id;插件没装、没启用,或 Space 还没注册时是 null。 */
export const businessSpace = (): string | null =>
  resolvePluginSpace(BUSINESS_PACKAGE_ID, usePluginStore.getState().plugins, useSpaceStore.getState().spaces.map((s) => s.id), (id) => pluginSpaceOwner.get(id))
const isBusiness = (pluginId: string): boolean => businessPlugin()?.id === pluginId

/**
 * aside = 这个窗口里该收起。正看着它的 Space 时先不收,离开了再收。
 * 个人这边还有没发出去的消息时也不收:那几句话只存在这一份里,收了就没处看、没处重发。发掉或删掉以后,离开时再收。
 * quiet = 提醒归那边发了。
 */
export const useBusinessPlace = create<BusinessPlace & { aside: boolean; quiet: boolean }>(() => ({ state: 'here', unitIds: [], aside: false, quiet: false }))
/** 因为归了组织那边而没登记的 Space。 */
export const asideSpaces = new Set<string>()
/** 收起之前的提醒、桌面快捷方式还指着它:切到接手的那个组织。 */
export function openAsideSpace(spaceId: string): boolean {
  const unit = asideSpaces.has(spaceId) ? useBusinessPlace.getState().unitIds[0] : undefined
  if (unit) void import('./components/localUnits').then((m) => m.switchToUnit(unit, m.localUnitName(unit)))
  return !!unit
}
export const pluginSetAside = (pluginId: string): boolean => useBusinessPlace.getState().aside && isBusiness(pluginId)

const HELD_MAX = 50
let held: Array<() => void> = []
/** 这条提醒现在能不能弹;不能 = 收下(压着或丢掉),调用方不用再管。 */
export function businessNoticeMayShow(pluginId: string, send: () => void): boolean {
  const { state, quiet } = useBusinessPlace.getState()
  if (!quiet || !isBusiness(pluginId)) return true
  const ws = useWorkspace.getState() as { getActiveLeaf?: () => { type: string } | null }
  if (ws.getActiveLeaf?.()?.type.startsWith(`plugin:${pluginId}:`)) return true // 它的页面开在别的 Space 里:那多半是操作的回执
  if (state === 'waiting') held = [...held.slice(1 - HELD_MAX), send]
  return false
}

const looking = (): boolean => { const owner = pluginSpaceOwner.get(useSpaceStore.getState().activeSpaceId); return !!owner && isBusiness(owner) }
/** 插件的发件箱(它的 src/actions.ts):每个组织、每个人一份,空了就没有这个键。 */
const unsent = (o: BusinessPlace['owner']): boolean => {
  const me = o?.accountId.split('::').pop() // 账号 id = 服务器地址::用户 id
  try { return !!o?.orgIds.some((id) => localStorage.getItem(`forsion-business.outbox.${id}.u:${me}`)) } catch { return false }
}
export function applyBusinessPlace(place: BusinessPlace): void {
  const quiet = place.state !== 'here' && !WINDOW_SPACE_ID && !looking()
  useBusinessPlace.setState({ state: place.state, unitIds: place.unitIds, owner: place.owner, quiet, aside: quiet && !unsent(place.owner) })
  if (place.state === 'waiting') return
  const due = place.state === 'here' ? held : []
  held = []
  for (const send of due) send()
}

let known: Promise<void> | null = null
/**
 * 问到第一个答案;装载 Space 之前等它,免得入口闪一下。不会失败:问不到就照常显示。
 * onAside:该收 / 该还的时候重新装载 Space。第一次调用才开始,不在模块顶层做 —— 这个模块和插件仓互相引用,打包后谁先初始化说不准。
 */
export function businessPlaceKnown(onAside: () => void): Promise<void> {
  return (known ??= (async () => {
    const api = typeof window === 'undefined' ? undefined : window.tangu?.localUnits
    if (!api?.businessPlace) return
    try {
      setPluginNoticeGate(businessNoticeMayShow, openAsideSpace)
      api.onBusinessPlace(applyBusinessPlace)
      useSpaceStore.subscribe((s, p) => {
        const cur = useBusinessPlace.getState()
        if (s.activeSpaceId !== p.activeSpaceId && cur.state !== 'here' && !cur.aside) applyBusinessPlace(cur)
      })
      applyBusinessPlace(await api.businessPlace())
    } catch (e) { console.warn('[business] could not ask where Business lives', e) }
    useBusinessPlace.subscribe((s, p) => { if (s.aside !== p.aside) onAside() })
  })())
}
