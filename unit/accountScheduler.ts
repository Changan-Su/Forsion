import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceWithSyncedFile, syncMemberEntry } from './memberDurability'

type Entry = { user: string; stamp: string }
const valid = (r: Entry) => typeof r.user === 'string' && /^[a-z0-9_-]{1,64}$/.test(r.user) &&
  typeof r.stamp === 'string' && /^[a-f0-9]{64}$/.test(r.stamp)

// Register an account BEFORE saving any clocks. The engine atomically stores the membership
// stamp alongside each rule. A crash can leave an empty registration, never an orphan clock.
export function accountScheduler(root: string, unitId: string, lifetime: AbortSignal,
  authorize: (user: string, stamp: string, signal: AbortSignal) => Promise<boolean | string>,
  admitted: (user: string) => boolean, kick: (user: string, stamp: string, signal: AbortSignal, ticket?: string) => Promise<Response>) {
  const dir = join(root, 'member-schedules')
  const name = (user: string, stamp: string) => createHash('sha256').update(JSON.stringify([unitId, user, stamp])).digest('hex')
  // Wake times are disposable. Restart consults the engine's authoritative last-fired state.
  const wake = new Map<string, number>()
  const generation = new Map<string, number>()
  let running = false
  const tick = async () => {
    if (running || lifetime.aborted) return
    running = true
    try {
      for (const file of await readdir(dir)) {
        if (lifetime.aborted) return
        if (!/^[a-f0-9]{64}$/.test(file) || (wake.get(file) ?? 0) > Date.now()) continue
        const before = generation.get(file)
        try {
          const item: Entry = JSON.parse(await readFile(join(dir, file), 'utf8'))
          if (!valid(item) || file !== name(item.user, item.stamp)) continue
          const { user, stamp } = item
          const signal = AbortSignal.any([lifetime, AbortSignal.timeout(10000)])
          if (!admitted(user)) continue
          const grant = await authorize(user, stamp, signal)
          if (!grant || !admitted(user)) continue
          signal.throwIfAborted()
          const result = await kick(user, stamp, signal, typeof grant === 'string' ? grant : undefined)
          if (!result.ok) { await result.body?.cancel(); continue }
          const { next, idle } = await result.json()
          if (generation.get(file) === before) wake.set(file, idle === true ? Infinity : Date.parse(next))
        } catch { /* Never reuse a previous grant during an outage. */ }
      }
    } catch { /* No schedules yet or unavailable storage. */ }
    finally { running = false }
  }
  const timer = setInterval(tick, 30000)
  timer.unref()
  lifetime.addEventListener('abort', () => clearInterval(timer), { once: true })
  return { tick, async ticket(user: string, stamp: string, signal: AbortSignal) {
    if (!valid({ user, stamp }) || !admitted(user)) return
    const grant = await authorize(user, stamp, signal)
    return typeof grant === 'string' && admitted(user) && !lifetime.aborted ? grant : undefined
  }, async save(user: string, stamp: string, dispatch: () => Promise<Response>) {
    if (!valid({ user, stamp })) throw Error('Invalid schedule reference')
    const key = name(user, stamp)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = join(dir, '.' + randomUUID()), file = join(dir, key)
    await replaceWithSyncedFile(tmp, file, JSON.stringify({ user, stamp }))
    try { await syncMemberEntry(file, root) } catch (error) {
      // Only unsupported directory operations may fall back to the file flush alone.
      const code = (error as NodeJS.ErrnoException)?.code
      if (!code || !['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(code)) throw error
      console.warn('[unit] Directory sync is unavailable for schedule registrations')
    }
    lifetime.throwIfAborted()
    try { return await dispatch() } finally {
      generation.set(key, (generation.get(key) ?? 0) + 1)
      wake.delete(key)
    }
  } }
}
