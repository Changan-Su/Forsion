/** Reference addresses are scoped to the source directory; file identities are
 * assigned only after the host resolves the reference. Basename references use
 * the host's vault-wide lookup, and standalone views pass path as both arguments. */
export function fileReferenceKey(pagePath: string, ref: string): string {
  const page = pagePath.replace(/\\/g, '/')
  const target = ref.replace(/\\/g, '/')
  if (page === target || !target.includes('/')) return target
  return `${page.slice(0, page.lastIndexOf('/') + 1)}\0${target}`
}

let sequence = 0
export const newFileIdentity = (): string => `\0file:${++sequence}`

export interface FileEntryIdentity { path: string | null; identity?: string }

/** All public reference aliases point at one immutable entry. Queues use its
 * stable identity, which survives moves and cannot collide with a reused path. */
export function publishFileEntry<T extends FileEntryIdentity>(entries: Record<string, T>, key: string, entry: T): Record<string, T> {
  const next = { ...entries }
  if (entry.identity) {
    for (const [alias, previous] of Object.entries(next)) {
      if (previous.identity === entry.identity) next[alias] = entry
    }
    next[entry.identity] = entry
  }
  next[key] = entry
  if (entry.path) next[entry.path] = entry
  return next
}

/** A calendar or notebook can have many cached files. Revalidate each physical
 * path once, with bounded concurrency, and stop at a vault switch. */
export async function refreshCachedFiles(
  state: () => { gen: number; entries: Record<string, FileEntryIdentity> },
  reload: (path: string) => Promise<void>,
): Promise<void> {
  const { gen, entries } = state()
  const paths = new Set(Object.values(entries).map(entry => entry.path))
  const queue = paths.values()
  const worker = async (): Promise<void> => {
    for (const path of queue) {
      if (state().gen !== gen) return
      if (path) await reload(path)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, paths.size) }, worker))
}
