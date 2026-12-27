import { promises as fs, type BigIntStats } from 'node:fs'
import path from 'node:path'

type Snapshot = {
  first: Map<string, { abs: string; prefix: number }>
  dirs: { dir: string; stamp: string }[]
  complete: boolean
  pending?: { prefix: number; checks: Promise<unknown>[]; result: Promise<boolean> }
}

async function directoryStamp(dir: string, root: string): Promise<string> {
  // The selected root may be an alias. DFS never descends through a child link.
  const s = dir === root ? await fs.stat(dir, { bigint: true }) : await fs.lstat(dir, { bigint: true })
  // A volume without file IDs or sub-second timestamps can hide a rename.
  if (!s.isDirectory() || !s.ino || !s.ctimeNs || !s.mtimeNs ||
      (s.ctimeNs % 1_000_000_000n === 0n && s.mtimeNs % 1_000_000_000n === 0n)) {
    throw new Error('Unreliable directory metadata')
  }
  return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join(':')
}

async function scan(root: string): Promise<Snapshot> {
  const first: Snapshot['first'] = new Map()
  const dirs: Snapshot['dirs'] = []
  const walk = async (dir: string): Promise<void> => {
    dirs.push({ dir, stamp: await directoryStamp(dir, root) })
    // Neither sorted paths nor parallel completion order give the first DFS match.
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      if (e.isDirectory()) await walk(path.join(dir, e.name))
      else if (e.isFile()) {
        const key = e.name.toLowerCase()
        if (!first.has(key)) first.set(key, { abs: path.join(dir, e.name), prefix: dirs.length })
      }
    }
  }
  try {
    await walk(root)
    return { first, dirs, complete: true }
  } catch (error) {
    // DFS stops at the first error. Only matches before it have a known order.
    if (!first.size) throw error
    return { first, dirs, complete: false }
  }
}

// An earlier duplicate can appear while the file is being checked, before
// the watch event. Check the shared directory prefix after all file checks.
function unchanged(snapshot: Snapshot, prefix: number, check: Promise<unknown>): Promise<boolean> {
  if (snapshot.pending) {
    snapshot.pending.prefix = Math.max(snapshot.pending.prefix, prefix)
    snapshot.pending.checks.push(check)
    return snapshot.pending.result
  }
  const result = Promise.resolve().then(async () => {
    const { prefix: limit, checks } = snapshot.pending!
    snapshot.pending = undefined
    await Promise.all(checks)
    for (let i = 0; i < limit; i += 16) {
      const group = snapshot.dirs.slice(i, Math.min(i + 16, limit))
      const same = await Promise.all(group.map(async ({ dir, stamp }) =>
        await directoryStamp(dir, snapshot.dirs[0].dir) === stamp))
      if (!same.every(Boolean)) return false
    }
    return true
  })
  snapshot.pending = { prefix, checks: [check], result }
  return result
}

export class BareAttachmentIndex {
  private current?: { root: string; scan: Promise<Snapshot> }

  invalidate(): void {
    this.current = undefined
  }

  /** Null is a verified miss. Undefined asks the caller to use its own live walk. */
  async find(root: string, key: string): Promise<{ abs: string; stat: BigIntStats } | null | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = this.current?.root === root ? this.current : (this.current = { root, scan: scan(root) })
      try {
        const snapshot = await current.scan
        if (this.current !== current) {
          if (this.current?.root !== root) return undefined
          continue
        }
        const hit = snapshot.first.get(key)
        if (!hit && !snapshot.complete) return undefined
        const file = hit ? fs.lstat(hit.abs, { bigint: true }).catch(() => null) : Promise.resolve(null)
        const valid = await unchanged(snapshot, hit?.prefix ?? snapshot.dirs.length, file).catch(() => false)
        const stat = await file
        if (this.current !== current) {
          // Join the rebuild started by a sibling lookup, never one for another vault.
          if (this.current?.root !== root) return undefined
          continue
        }
        if (valid && !hit) return null
        if (valid && hit && stat?.isFile()) return { abs: hit.abs, stat }
        this.invalidate()
        if (valid && !stat) return undefined
      } catch {
        if (this.current === current) this.invalidate()
        return undefined
      }
    }
    return undefined
  }
}
