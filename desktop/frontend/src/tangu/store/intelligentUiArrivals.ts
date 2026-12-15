// A successful live answer may move its cards from inline to the voice footer in
// the same commit. Keep the event on the message side until a mounted card paints.
const arrivals = new Map<string, Set<string>>()

export function uiArrivalKey(sessionId: string, messageId: string, callId: string): string {
  return JSON.stringify([sessionId, messageId, callId])
}

export function publishUIArrivals(keys: Set<string>): void {
  if (!keys.size || typeof document === 'undefined' || document.hidden || typeof requestAnimationFrame !== 'function') return
  for (const key of keys) arrivals.set(key, keys)
  // Drop unclaimed events after the first paint. A later history mount must stay still.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const key of keys) if (arrivals.get(key) === keys) arrivals.delete(key)
  }))
}

export function consumeUIArrival(key: string): boolean {
  return arrivals.delete(key)
}
