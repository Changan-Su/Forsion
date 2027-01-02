/** A local preference can be shared by many mounted Views. Listen once per window and
 * preference family. A clear or a manual invalidation without a key refreshes everyone. */
export function preferenceEvents(event: string, prefix: string) {
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of [...listeners]) listener() }
  const storage = (change: StorageEvent) => {
    if (change.key == null || change.key.startsWith(prefix)) notify()
  }
  return (listener: () => void) => {
    if (!listeners.size) {
      window.addEventListener(event, notify)
      window.addEventListener('storage', storage)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size) return
      window.removeEventListener(event, notify)
      window.removeEventListener('storage', storage)
    }
  }
}
