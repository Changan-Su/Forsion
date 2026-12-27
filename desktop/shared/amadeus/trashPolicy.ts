/** 笔记库回收站(`.trash`)里的东西留多少天。桌面与手机共用这一份判断。 */
export const TRASH_DAY_CHOICES = [7, 30, 90, 0] as const
export const DEFAULT_TRASH_DAYS = 30
const DAY = 864e5

export interface TrashPolicy {
  /** 删除几天后清掉;0 = 从不。 */
  days: number
  /** 这个库开始自动清理的时间(毫秒)。这之前删的从这一刻起算,第一次打开不会一下清掉攒了很久的东西。 */
  since: number
}

/** 毫秒时间戳(2001 年以后)。更小的多半是秒或坏数据,按毫秒算会当成几十年前删的。 */
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 1e12

/** 存着的天数。没存过 = 缺省值;存着但认不出 = null,调用方这一轮不清。 */
export function storedTrashDays(v: unknown): number | null {
  if (v === undefined || v === null) return DEFAULT_TRASH_DAYS
  return (TRASH_DAY_CHOICES as readonly unknown[]).includes(v) ? (v as number) : null
}

export const storedTrashSince = (v: unknown): number | null => (isTime(v) ? v : null)

/** 到期时间(毫秒);null = 不会自动清(从不,或不知道什么时候删的)。 */
export function trashExpiry(deletedAt: unknown, policy: TrashPolicy): number | null {
  if (!isTime(deletedAt) || !isTime(policy.since) || !(policy.days > 0)) return null
  return Math.max(deletedAt, policy.since) + policy.days * DAY
}

/** 账本里能认的一条。认不出的既不据它删文件,也不清掉这条记录。 */
export const isTrashRecord = (v: unknown): v is { original: string; deletedAt: number } =>
  !!v && typeof v === 'object' && typeof (v as { original?: unknown }).original === 'string'
