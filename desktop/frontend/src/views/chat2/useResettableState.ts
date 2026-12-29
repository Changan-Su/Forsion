import { useCallback, useRef, useState, type SetStateAction } from 'react'

/** Skip resets of untouched chat controls. A write may still be queued in a
 * transition, so checking the value from the last render can miss it. */
export function useResettableState<T>(initial: T) {
  const [value, commit] = useState(initial)
  const written = useRef(false)
  const set = useCallback((next: SetStateAction<T>) => {
    written.current = true
    commit(next)
  }, [])
  const reset = useCallback(() => {
    if (!written.current) return
    written.current = false
    commit(initial)
  }, [initial])
  return [value, set, reset] as const
}
