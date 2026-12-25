// Broadcast invalidation only. Receivers must re-read their own host evidence.
export function announcePluginRuntimeChanged(): void {
  if (typeof window === 'undefined' || window.tangu?.mobile || window.tangu?.unitPage) return
  window.dispatchEvent?.(new Event('forsion:plugin-runtime-changed'))
  window.tangu?.requestMainAction?.('extensions-changed', JSON.stringify({ type: 'plugin-runtime', ids: [] }))
}

/** 同窗走 DOM 事件,其他窗口走主进程广播。消息只通知重查,不携带可信的启停状态。 */
export function subscribePluginRuntimeChanged(refresh: () => void): () => void {
  const off = window.tangu?.onMainAction?.((action, payload) => {
    if (action !== 'extensions-changed' || !payload) return
    try { if (JSON.parse(payload)?.type === 'plugin-runtime') refresh() } catch { /* unrelated payload */ }
  })
  window.addEventListener('forsion:plugin-runtime-changed', refresh)
  return () => {
    off?.()
    window.removeEventListener('forsion:plugin-runtime-changed', refresh)
  }
}
