/**
 * 个人这边的商业版现在归谁:组织的 Unit 接手了就收起个人这边的入口和提醒,没接手就照常。只有个人那份用。
 * 无 Electron 依赖,vitest 直测。
 *
 *   here    照常显示、照常提醒;
 *   moved   当前账号的每个组织都有自己的 Unit、连着、商业版能用 → 入口收起,提醒由那边发;
 *   waiting 上次是 moved,这会儿没接上(刚启动、那边崩了正在重启)。入口先不冒出来,提醒由渲染层压着:
 *           接上了就丢掉(那边会发),到时候还没接上就变回 here、补发出来。
 *
 * 只认「确实」:登录或组织列表读不出、组织还没有 Unit(例如只读的组织),都不算 moved。
 * 不写任何用户设置:插件照常装着、开着,只是入口不显示。
 */
import { readFileSync, rmSync, writeFileSync } from 'fs'
import type { CurrentAccount, OrgUnitEntry } from './orgBackground'
import type { BusinessPlace } from '../shared/localUnits'

/** 没接上多久就把入口和提醒还回来。 */
const WAIT_MS = 60_000

export function createBusinessPlace(d: {
  account(): CurrentAccount
  /** 上一次问到的、当前账号所在的组织 id;没问到过 = null。 */
  memberOf(): ReadonlySet<string> | null
  units(): OrgUnitEntry[] | null
  /** 连着、商业版也能用的 Unit。 */
  ready(): ReadonlySet<string>
  /** 反复起不来,已经不再试了。 */
  failed(unitId: string): boolean
  /** 记着「这个账号上次是 moved」,下次启动先按 waiting 来。读不出 = 没记着。 */
  file: string
  onChange(place: BusinessPlace): void
}) {
  let place: BusinessPlace = { state: 'here', unitIds: [] }
  let owner: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const recall = (): string | null => {
    try { const v = (JSON.parse(readFileSync(d.file, 'utf8')) as { accountId?: unknown }).accountId; return typeof v === 'string' && v ? v : null } catch { return null }
  }
  const remember = (accountId: string | null): void => {
    owner = accountId
    try { if (accountId) writeFileSync(d.file, JSON.stringify({ accountId })); else rmSync(d.file, { force: true }) } catch { /* 记不住:下次启动入口先露一会儿 */ }
  }
  const become = (next: BusinessPlace): void => {
    if (next.state !== 'waiting' && timer) { clearTimeout(timer); timer = null }
    if (next.state === place.state && next.unitIds.join() === place.unitIds.join()) return
    place = next
    d.onChange(place)
  }
  const here = (): void => { if (owner) remember(null); become({ state: 'here', unitIds: [] }) }

  const check = (): void => {
    const account = d.account()
    const members = d.memberOf()
    const units = d.units()
    const mine = account && members && units
      ? [...members].map((id) => units.find((u) => u.org.id === id && u.org.accountId === account)?.id) : null
    if (account && mine?.length && mine.every((id) => id && d.ready().has(id))) {
      if (owner !== account) remember(account)
      become({ state: 'moved', unitIds: mine as string[] })
      return
    }
    if (account === null || (account && owner !== account) || members?.size === 0 || mine?.some((id) => id && d.failed(id))) { here(); return }
    if (!owner) { become({ state: 'here', unitIds: [] }); return }
    timer ??= setTimeout(() => { timer = null; here() }, WAIT_MS)
    timer.unref?.()
    become({ state: 'waiting', unitIds: place.unitIds })
  }
  owner = recall()
  return { check, get: (): BusinessPlace => place }
}
