/**
 * The data directory's run lock: `run.lock` holds the owner's pid as bare decimal text (older Units read it with
 * `Number()`, so the format stays that way for rollbacks). On Linux a sidecar `run.lock.boot` records `<pid> <boot id>`
 * so a lock left over from before a host reboot is recognised even when its pid now belongs to another process.
 *
 * A lock is only reclaimed when it is certainly stale; anything uncertain keeps refusing, because two Units on one
 * data directory is worse than a start that waits for an operator.
 */
import { open, readFile, rm, writeFile } from 'node:fs/promises'

export interface RunLockHost {
  pid: number
  /** Kernel boot identity, or undefined where the platform has no cheap exact one. */
  bootId(): Promise<string | undefined>
  /** `process.kill(pid, 0)` semantics: true when the pid exists (including EPERM). */
  alive(pid: number): boolean
}

const linuxBootId = async () => {
  if (process.platform !== 'linux') return undefined
  try { return (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim() || undefined } catch { return undefined }
}

export const processRunLockHost: RunLockHost = {
  pid: process.pid,
  bootId: linuxBootId,
  alive(pid) {
    try { process.kill(pid, 0); return true }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; return true }
  },
}

const sidecar = (lockPath: string) => `${lockPath}.boot`

async function lockIsStale(lockPath: string, pid: number, host: RunLockHost) {
  // In a container the Unit is usually pid 1 on every start, so a lock left by an unclean stop names this very process.
  if (pid === host.pid) return true
  // A different boot id proves every process from that boot is gone. Only trust the sidecar when it names the same pid.
  const current = await host.bootId()
  if (current) {
    const recorded = await readFile(sidecar(lockPath), 'utf8').catch(() => '')
    const [sidePid, bootId] = recorded.trim().split(/\s+/)
    if (Number(sidePid) === pid && bootId && bootId !== current) return true
  }
  return !host.alive(pid)
}

export async function acquireRunLock(lockPath: string, host: RunLockHost = processRunLockHost) {
  let lock
  try { lock = await open(lockPath, 'wx', 0o600) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    // An empty or unreadable lock may be a concurrent starter between create and write: keep refusing.
    const pid = Number(await readFile(lockPath, 'utf8'))
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('Unit startup is locked; inspect data/run.lock')
    if (!await lockIsStale(lockPath, pid, host)) throw new Error('This Unit is already running')
    await rm(sidecar(lockPath), { force: true }); await rm(lockPath)
    lock = await open(lockPath, 'wx', 0o600)
  }
  try { await lock.writeFile(String(host.pid)) } finally { await lock.close() }
  const bootId = await host.bootId()
  if (bootId) await writeFile(sidecar(lockPath), `${host.pid} ${bootId}\n`, { mode: 0o600 }).catch(() => {})
  else await rm(sidecar(lockPath), { force: true }).catch(() => {})
}

/** Sidecar first: a crash in between leaves a bare-pid lock, which falls back to the pid checks. */
export async function releaseRunLock(lockPath: string) {
  await rm(sidecar(lockPath), { force: true }).catch(() => {})
  await rm(lockPath, { force: true })
}
