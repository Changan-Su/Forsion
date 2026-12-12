import { nativeFeatureEnabled } from '../../shared/nativeFeatures'
import { PRODUCT } from './product'
import { isDelegatedAdmin } from './services/delegatedAdmin'

/** Keep the requested id across the OS window boundary. Only the destination
 * resolves it into a Space and an optional page, including restored shortcuts. */
export function resolveSpaceLanding(requested: string) {
  const agents = requested === 'agents' && !isDelegatedAdmin() && nativeFeatureEnabled(PRODUCT, 'tangu')
  return { id: agents ? 'tangu' : requested, agents }
}

export const HOME_SLOT_KEY = 'forsion_home_slot_space'
/** 用户**自己放进**主位的 Space id(可能指向一个当前没注册的 Space);没设过 = null。 */
export function homeSlotChoice(): string | null {
  try { return localStorage.getItem(HOME_SLOT_KEY) || null } catch { return null } // 隐私模式
}

// 主位从旧 Agents 改选 Tangu 时按钮不会重挂,普通点击和对象菜单都在执行时读。
export function homeSlotRequest(id: string): string {
  return id === 'tangu' && homeSlotChoice() === 'agents' ? 'agents' : id
}
