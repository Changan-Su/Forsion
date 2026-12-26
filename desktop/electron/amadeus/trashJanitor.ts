import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { storedTrashDays, storedTrashSince, TRASH_DAY_CHOICES, type TrashPolicy } from '@amadeus-shared/trashPolicy'
import { isDevMode } from '../forsionHome'
import { writeFileDurable } from './fs/renameAtomic'
import type { VaultManager } from './fs/vaultManager'

const DAY = 864e5
/** 开库后等一会儿再清,不和启动抢磁盘。 */
const FIRST_SWEEP_DELAY = 30_000

/** days:删除几天后清掉,没有 = 缺省值。since:每个库开始自动清理的时间(库根 → 毫秒),这之前删的从这一刻起算。 */
interface Stored { days?: unknown; since?: Record<string, unknown> }

const settingsFile = (): string => path.join(app.getPath('userData'), isDevMode() ? 'amadeus-trash.dev.json' : 'amadeus-trash.json')

/** 只有文件不存在才当没设过;读不了、解析不了都抛,不拿缺省值去删东西,也不覆盖那份文件。 */
async function read(): Promise<Stored> {
  let raw: string
  try { raw = await fs.readFile(settingsFile(), 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw e
  }
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('amadeus-trash-malformed')
  return value as Stored
}

/**
 * 笔记库回收站的自动清理:开库后一次,之后每天一次,只清当前打开的库。
 * 天数读不出或认不出 = 不知道用户怎么选的,这一轮不清。
 */
export function createTrashJanitor(deps: {
  vault: Pick<VaultManager, 'getRoot' | 'purgeExpiredTrash'>
  eligible: (root: string) => boolean
  track: (work: Promise<unknown>) => void
  onRemoved: () => void
}) {
  let queue: Promise<unknown> = Promise.resolve()
  /** 读这个库的设置;days 传了就先存下。第一次见到这个库时记下起算时间。 */
  const load = (root: string, days?: number): Promise<TrashPolicy | null> => {
    const work = queue.then(async () => {
      const stored = await read()
      const key = path.resolve(root)
      const known = storedTrashSince(stored.since?.[key])
      const since = known ?? Date.now()
      if (known === null || days !== undefined) {
        await writeFileDurable(settingsFile(), `${settingsFile()}.${randomUUID()}.tmp`, `${JSON.stringify({
          ...stored, ...(days === undefined ? {} : { days }), since: { ...stored.since, [key]: since },
        }, null, 2)}\n`)
      }
      const kept = days ?? storedTrashDays(stored.days)
      return kept === null ? null : { days: kept, since }
    })
    queue = work.catch(() => {})
    return work
  }
  const current = (): string | null => {
    const root = deps.vault.getRoot()
    return root && deps.eligible(root) ? root : null
  }
  const sweep = async (): Promise<void> => {
    const root = current()
    if (!root) return
    const policy = await load(root)
    if (!policy?.days) return
    const purge = deps.vault.purgeExpiredTrash(policy, root)
    deps.track(purge) // 换库会等登记的写,不会删到一半换了根
    if (await purge) deps.onRemoved()
  }
  const run = (): Promise<void> => sweep().catch((e) => console.warn('[amadeus] trash cleanup skipped', e))
  let first: ReturnType<typeof setTimeout> | null = null
  setInterval(() => void run(), DAY).unref?.()

  return {
    sweep: run,
    sweepSoon: (): void => {
      if (first) clearTimeout(first)
      first = setTimeout(() => void run(), FIRST_SWEEP_DELAY)
      first.unref?.()
    },
    policy: async (): Promise<TrashPolicy | null> => {
      const root = current()
      return root ? load(root) : null
    },
    setDays: async (days: number): Promise<TrashPolicy | null> => {
      if (!(TRASH_DAY_CHOICES as readonly number[]).includes(days)) throw new Error('Bad trash retention')
      const root = current()
      return root ? load(root, days) : null
    },
  }
}
