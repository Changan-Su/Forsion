// Broadcast invalidation only. Receivers must re-read their own host evidence.
export function announcePluginRuntimeChanged(): void {
  if (typeof window === 'undefined' || window.tangu?.mobile || window.tangu?.unitPage) return
  window.dispatchEvent?.(new Event('forsion:plugin-runtime-changed'))
  window.tangu?.requestMainAction?.('extensions-changed', JSON.stringify({ type: 'plugin-runtime', ids: [] }))
}
