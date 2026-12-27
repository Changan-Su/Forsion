import { promises as fs, type BigIntStats } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

export function directoryId(st: BigIntStats): string {
  const id = `${st.dev}:${st.ino}`
  // Windows exposes a creation time. Filesystems without one can report ctime as birthtime.
  return process.platform === 'win32' && st.birthtimeNs > 0n ? `${id}:${st.birthtimeNs}` : id
}

export function sameDirectory(st: BigIntStats, id: string): boolean {
  // Pending handoffs from older builds stored only the device and inode.
  return st.isDirectory() && (directoryId(st) === id || `${st.dev}:${st.ino}` === id)
}

const RETRY_DELAYS_MS = [50, 100]

export async function removeCreatedDirectory(
  at: string, id: string, inside: () => Promise<boolean>,
): Promise<'removed' | 'missing' | 'left'> {
  for (let attempt = 0; ; attempt++) {
    let insideVault = false
    try {
      insideVault = await inside()
      if (!insideVault) return 'left'
      const st = await fs.lstat(at, { bigint: true })
      if (st.ino === 0n || !sameDirectory(st, id)) return 'left'
      // rmdir leaves a directory alone if anyone has put something in it.
      await fs.rmdir(at)
      return 'removed'
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'ENOENT') return insideVault ? 'missing' : 'left'
      const pause = RETRY_DELAYS_MS[attempt]
      if (pause === undefined || (code !== 'EPERM' && code !== 'EBUSY')) return 'left'
      await delay(pause)
    }
  }
}
