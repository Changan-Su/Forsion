import { nativeFeatureEnabled } from '../../shared/nativeFeatures'
import { pluginSpaceOwner } from './stores/spaceProgress'
import { PRODUCT } from './product'
import { isDelegatedAdmin } from './services/delegatedAdmin'

/** Tangu 里的三个入口页(12-12):旧 Agents / 自动化 / 造物 Space 的落点都改成 Tangu 加这一页。 */
export type TanguPage = 'agents' | 'automation' | 'artificial' | 'coding' | 'image-studio'

/** 这几道闸在工作区 store 之前就要能问(Space 独立窗的落点在模块加载时定),所以不 import builtins / spaces,
 *  直接照它们的判据再写一遍:自动化 = spaces.tsx 原来注册 Space 的闸,造物 = builtins/artificial 的 artificialAvailable
 *  加上内置插件开关(builtins/index 的 readFlag 口径:没存过 = 开)。 */
const tanguHere = (): boolean => !isDelegatedAdmin() && nativeFeatureEnabled(PRODUCT, 'tangu')
export const automationInTangu = (): boolean =>
  tanguHere() && nativeFeatureEnabled(PRODUCT, 'automation') && (!!window.tangu?.backendStatus || !!window.tangu?.automationActions)
export const artificialHostAvailable = (): boolean =>
  PRODUCT.nativeFeatures === undefined && PRODUCT.spaces.includes('artificial') && !!window.tangu?.productsList
const artificialSwitchOn = (): boolean => { try { return localStorage.getItem('builtin.artificial.enabled') !== '0' } catch { return true } }
export const artificialInTangu = (): boolean => tanguHere() && artificialHostAvailable() && artificialSwitchOn()

export const codingInTangu = () => artificialInTangu() && PRODUCT.spaces.includes('coding') && !!window.tangu?.codePreviewServe
export const imageInTangu = () => {
  if (!artificialInTangu()) return false
  try { return localStorage.getItem('builtin.image-studio.enabled') !== '0' } catch { return true }
}

export type LandingPage = TanguPage | 'public' | 'forsion-todo'

const PAGE_GATES: Record<TanguPage, () => boolean> = { agents: tanguHere, automation: automationInTangu, artificial: artificialInTangu, coding: codingInTangu, 'image-studio': imageInTangu }
const isTanguPage = (id: string): id is TanguPage => Object.prototype.hasOwnProperty.call(PAGE_GATES, id)

/** Keep the requested id across the OS window boundary. Only the destination
 * resolves it into a Space and an optional page, including restored shortcuts.
 * 闸不通(插件关了 / 没有本机引擎)就原样返回,交给「Space 没注册」那条老回落。 */
export function resolveSpaceLanding(requested: string): { id: string; page: LandingPage | null } {
  if (requested === 'public' && nativeFeatureEnabled(PRODUCT, 'public')) return { id: 'amadeus', page: requested }
  if (requested === 'forsion-todo' && !pluginSpaceOwner.has(requested) && nativeFeatureEnabled(PRODUCT, 'calendar')) {
    try {
      if (PRODUCT.nativeFeatures !== undefined || localStorage.getItem('builtin.calendar.enabled') !== '0') return { id: 'calendar', page: requested }
    } catch { /* fall through to the original address */ }
  }
  const page = isTanguPage(requested) && PAGE_GATES[requested]() ? requested : null
  return { id: page ? 'tangu' : requested, page }
}

export const HOME_SLOT_KEY = 'forsion_home_slot_space'
/** 用户**自己放进**主位的 Space id(可能指向一个当前没注册的 Space);没设过 = null。 */
export function homeSlotChoice(): string | null {
  try { return localStorage.getItem(HOME_SLOT_KEY) || null } catch { return null } // 隐私模式
}

// 主位从旧 Agents / 自动化 / 造物改选 Tangu 时按钮不会重挂,普通点击和对象菜单都在执行时读。
export function homeSlotRequest(id: string): string {
  const choice = homeSlotChoice()
  const landing = choice && resolveSpaceLanding(choice)
  return choice && landing && landing.id === id && landing.page ? choice : id
}
