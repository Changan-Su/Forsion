const locks = new WeakMap<HTMLElement, { count: number; initial: boolean }>()

/** Dialogs can be portaled outside the root. The last holder restores the body's original value. */
export function holdInteraction(body: HTMLElement = document.body): () => void {
  const lock = locks.get(body) ?? { count: 0, initial: body.inert }
  locks.set(body, lock)
  lock.count++
  body.inert = true
  let released = false
  return () => {
    if (released) return
    released = true
    if (--lock.count === 0) {
      body.inert = lock.initial
      locks.delete(body)
    }
  }
}
