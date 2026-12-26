// 当前生效的主页目的地(桌面端 HomeWorkspace 画的那一份):默认项偏好 + 本窗口里的显式选择。
// 从 HomeWorkspace 原样搬出,让对话卡头的「放到主页」不必静态导入整个主页工作区(会成环、拖大对话包)。
import { useSyncExternalStore } from 'react'
import { useSelection } from './homeSelection'
export { useSelection } from './homeSelection'
import { useHomepageClaimed } from '../builtins/homepage'
import { useBuiltins } from '../builtins'
import { vaultScopeKey, vaultScopePending } from '@amadeus/store/vaultKind'
import { usePageStore } from '@amadeus/store/pageStore'
import { museAvailable } from '../features/runtime'
import type { HomeOwner } from '../services/backendService'
import { museFile } from './homeFile'
import { useHomeAccount } from './homeAccount'

/** 主页文件在别处被改了(detail: { name, slug? }):挂着的 ObjectGrid 按名重读,HomeMaintenance 重读列表。 */
export const homeChangedEvent = 'forsion-home-changed'

export type Destination = { vault?:boolean; automatic?: boolean; owner: HomeOwner; name: string; slug?:string }

// No saved home means Daily planner. A stored JSON null reads the same: it is what un-starring a home
// writes, and what choosing the removed classic home left behind. A preference that cannot be read or
// parsed is unknown, not empty: it never seeds and is never overwritten.
export const isUnset = (raw: string | null | undefined): boolean => raw === null || raw === 'null'
const defaultEvent = 'forsion-home-default'
export function subscribeDefault(update: () => void) {
  window.addEventListener(defaultEvent, update)
  window.addEventListener('storage', update)
  return () => {
    window.removeEventListener(defaultEvent, update)
    window.removeEventListener('storage', update)
  }
}
export function preference(key: string) {
  try { return localStorage.getItem(key) } catch { return undefined }
}
export function writeDefault(key: string, value: Destination | null) {
  localStorage.setItem(key, JSON.stringify(value))
  window.dispatchEvent(new Event(defaultEvent))
}
export function readDefault(raw: string | null | undefined): Destination | null {
  try {
    const d = JSON.parse(raw || 'null')
    if (typeof d?.name === 'string' && (d.owner === 'human' || (d.owner === 'muse' && d.name === museFile && museAvailable()))) return d
  } catch { /* Keep the invalid preference untouched. */ }
  return null
}

// Both native panels can unmount independently. Only an explicit selection changes
// the current home; pinning a default is a separate, persistent preference.


export function homeScopeKeys(account: string, vault: string | null | undefined, identity: string) {
  return { scope: JSON.stringify([account, identity]), pref: 'forsion.home.default.' + JSON.stringify([account, vault]) }
}

const wantsMuse = (raw: string | null | undefined): boolean => {
  try { return JSON.parse(raw || 'null')?.owner === 'muse' } catch { return false }
}

export function useDestination(scope: string, pref: string) {
  const raw = useSyncExternalStore(subscribeDefault, () => preference(pref))
  const claimed = useHomepageClaimed()
  const saved = readDefault(raw)
  const local = useSelection(s => s.scope === scope ? s.value : undefined)
  const choice = local !== undefined ? local : saved
  const selected = claimed && choice?.automatic ? null : choice
  const muse = useBuiltins(s => s.enabled.muse) && museAvailable()
  const current = !muse && !selected?.slug && selected?.owner === 'muse' ? null : selected
  return {
    muse, saved, claimed, current,
    needsDefault: isUnset(raw) && !claimed && !local,
    // Muse is this home's owner but is off here: show Daily planner without touching the preference
    museAway: !claimed && !current && (local ? local.owner === 'muse' : local === undefined && wantsMuse(raw)),
  }
}

/** 「放到主页」该往哪写。layout = 主页插件的本机摆放(homeWidgets,只有它接管主页时才有人画);vault = 智库里的仪表盘文件;
 *  object = 引擎对象库里人的主页(human);readonly = Muse / Agent 的主页(这里写不进去);pending = 主页还没定下来;
 *  none = 这个端的主页收不了小组件(网页 / 手机的今日安排只存在本机)。 */
export type HomePlace =
  | { kind: 'layout' }
  | { kind: 'vault'; path: string }
  | { kind: 'object'; name: string }
  | { kind: 'readonly' }
  | { kind: 'pending' }
  | { kind: 'none' }

/** 纯分流,和 builtins/homepage 的 HomepageSlot + HomeWorkspace 画什么一一对应。desktop = 走 HomeWorkspace(不是 PortableHome)。
 *  known = 账号身份已定;还没定时主页只画骨架(选目的地用的是上次的账号提示),文件型落点一律 pending,不写。 */
export function homePlaceOf(desktop: boolean, d: { current: Destination | null; claimed: boolean }, known = true): HomePlace {
  if (!desktop) return { kind: d.claimed ? 'layout' : 'none' }
  const { current } = d
  if (!current) return { kind: d.claimed ? 'layout' : 'pending' }
  if (current.owner === 'human' && !current.slug && !known) return { kind: 'pending' }
  if (current.vault) return { kind: 'vault', path: current.name }
  if (current.owner !== 'human' || current.slug) return { kind: 'readonly' }
  return { kind: 'object', name: current.name }
}

const isDesktopHome = (): boolean => !!(window.tangu?.backendStatus && window.tangu.platform)

/** 当前主页的写入落点。账号与 HomepageSlot 一致(上次的账号提示),否则默认项的键对不上。 */
export function useHomePlace(): HomePlace {
  const { account, known } = useHomeAccount()
  const vault = usePageStore(s => s.vaultRoot)
  const opening = usePageStore(vaultScopePending)
  const identity = usePageStore(vaultScopeKey)
  const { scope, pref } = homeScopeKeys(account, vault, identity)
  const d = useDestination(scope, pref)
  return opening ? { kind: 'pending' } : homePlaceOf(isDesktopHome(), d, known)
}
