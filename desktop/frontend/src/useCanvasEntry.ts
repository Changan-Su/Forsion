import { useSyncExternalStore } from 'react'
import { imageInTangu } from './spaceLanding'

// Image renderers also mount in lightweight note/file contexts. Reading a gate
// here must not initialize the built-in registry or the notes plugin store.
const listeners = new Set<() => void>()
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function refreshCanvasEntry(): void {
  for (const listener of listeners) listener()
}

export function useCanvasEntry(): boolean {
  return useSyncExternalStore(subscribe, imageInTangu, () => false)
}
