import { promises as fs, type Stats } from 'node:fs'
import path from 'node:path'

type Snapshot = {
  first: Map<string, { abs: string; prefix: number }>
  dirs: { dir: string; stamp: string }[]
  pending?: { prefix: number; result: Promise<boolean> }
}

async function directoryStamp(dir: string): Promise<string> {
  const s = await fs.stat(dir, { bigint: true })
  return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join(':')
}

async function scan(root: string): Promise<Snapshot> {
  const first: Snapshot['first'] = new Map()
  const dirs: Snapshot['dirs'] = []
  const walk = async (dir: string): Promise<void> => {
    dirs.push({ dir, stamp: await directoryStamp(dir) })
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
  await walk(root)
  return { first, dirs }
}

// Watch events can arrive after the next lookup. An earlier duplicate leaves
// the old file intact, but changes a directory visited before the first hit.
function unchanged(snapshot: Snapshot, prefix: number): Promise<boolean> {
  if (snapshot.pending) {
    snapshot.pending.prefix = Math.max(snapshot.pending.prefix, prefix)
    return snapshot.pending.result
  }
  // Only coalesce requests made before the first stat starts.
  const result = Promise.resolve().then(async () => {
    const limit = snapshot.pending!.prefix
    snapshot.pending = undefined
    for (let i = 0; i < limit; i += 16) {
      const group = snapshot.dirs.slice(i, Math.min(i + 16, limit))
      const same = await Promise.all(group.map(async ({ dir, stamp }) => await directoryStamp(dir) === stamp))
      if (!same.every(Boolean)) return false
    }
    return true
  })
  snapshot.pending = { prefix, result }
  return result
}

export class BareAttachmentIndex {
  private current?: { root: string; scan: Promise<Snapshot> }

  invalidate(): void {
    this.current = undefined
  }

  /** Null is a fresh miss. Undefined asks the caller to use its own live walk. */
  async find(root: string, key: string): Promise<{ abs: string; stat: Stats } | null | undefined> {
    const cached = this.current?.root === root ? this.current : undefined
    const current = cached ?? (this.current = { root, scan: scan(root) })
    try {
      const snapshot = await current.scan
      if (this.current !== current) return undefined
      const hit = snapshot.first.get(key)
      const valid = await unchanged(snapshot, hit?.prefix ?? snapshot.dirs.length)
      if (this.current !== current) return undefined
      if (valid) {
        if (!hit) return cached ? undefined : null
        const stat = await fs.lstat(hit.abs)
        if (stat.isFile() && this.current === current) return { abs: hit.abs, stat }
      } else if (cached) {
        // A change before the watcher notification needs one fresh scan. If
        // that scan also races a change, fall back to the caller's live walk.
        this.invalidate()
        return this.find(root, key)
      }
    } catch {
      // Never publish a partial scan or trust a path that could not be checked.
    }
    if (this.current === current) this.invalidate()
    return undefined
  }
}
