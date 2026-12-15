import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validateRemoteAccount, type MemberAuthority } from './remoteAccount'

type Entry = { user: string; stamp: string }
const valid = (r: Entry) => typeof r.user === 'string' && /^[a-z0-9_-]{1,64}$/.test(r.user) &&
  typeof r.stamp === 'string' && /^[a-f0-9]{64}$/.test(r.stamp)

// Register an account BEFORE saving any clocks. The engine atomically stores the membership
// stamp alongside each rule. A crash can leave an empty registration, never an orphan clock.
export function memberScheduler(root: string, authority: MemberAuthority, lifetime: AbortSignal,
  admitted: (user: string) => boolean, kick: (user: string, stamp: string, signal: AbortSignal) => Promise<Response>) {
  const { unitId, origin, credential } = authority
  const dir = join(root, 'member-schedules')
  const url = new URL('/api/units/' + unitId + '/member-schedule', validateRemoteAccount({ origin }).origin)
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
          const device = await credential(signal)
          if (!device?.unitSecret || device.unitId !== unitId) continue
          const reply = await fetch(url, { method: 'POST', signal, redirect: 'error', credentials: 'omit',
            headers: { 'Content-Type': 'application/json', 'X-Unit-Secret': device.unitSecret },
            body: JSON.stringify({ user, stamp }) })
          await reply.body?.cancel()
          if (reply.status !== 204 || !admitted(user)) continue
          const result = await kick(user, stamp, signal)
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
  return { tick, async save(user: string, stamp: string, dispatch: () => Promise<Response>) {
    if (!valid({ user, stamp })) throw Error('Invalid schedule reference')
    const key = name(user, stamp)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = join(dir, '.' + randomUUID())
    await writeFile(tmp, JSON.stringify({ user, stamp }), { flag: 'wx', mode: 0o600 })
    await rename(tmp, join(dir, key))
    lifetime.throwIfAborted()
    try { return await dispatch() } finally {
      generation.set(key, (generation.get(key) ?? 0) + 1)
      wake.delete(key)
    }
  } }
}
