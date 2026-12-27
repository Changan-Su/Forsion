/** 锁定窗口(electron/orgLockWindow.ts ↔ frontend/src/orgLock)两边共用的类型。 */
import type { OrgLockReason } from './localUnits'

/** 上一次点「重新核对」「登录」的结果。 */
export type OrgLockNote = 'still_removed' | 'offline' | 'signed_out' | 'other_account' | 'login_other' | 'login_expired' | 'login_failed'
export interface OrgLockView {
  locale: 'zh' | 'en'
  /** 组织这份 Unit 的名字。 */
  name: string
  /** 给人看的文件夹位置。 */
  path: string
  reason: OrgLockReason
  busy: 'checking' | 'signing_in' | null
  /** 正在登录时,浏览器里要对上的验证码。 */
  code?: string
  note?: OrgLockNote
}
export type OrgLockAction = 'recheck' | 'login' | 'cancel_login' | 'personal'
export const ORG_LOCK_CHANNELS = { state: 'orgLock:state', get: 'orgLock:get', action: 'orgLock:action' } as const
