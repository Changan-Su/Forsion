/**
 * 整窗重载。打包版的页面是 file:,渲染层自己 location.reload() 会被主进程 hardenNav 当成一次 file: 导航拦下,
 * 静默无效(dev 走 http://localhost,拦不到,所以平时看不出来)。有宿主桥就请主进程重载这扇窗;
 * 网页 / 手机 / 没有这座桥的台架页照旧 location.reload()。
 */
import { saveOpenMdEditors } from './views/openMdEditors'

export function reloadWindow(): void {
  const viaHost = typeof window === 'undefined' ? undefined : window.tangu?.reloadWindow
  if (typeof viaHost !== 'function' && (typeof window === 'undefined' || !window.amadeusLocal)) {
    location.reload()
    return
  }
  // Only workspace Markdown saves have a timeout. A database edit may still exist solely in this page.
  const saving = saveOpenMdEditors()
  const editors = saving && Promise.race([saving, new Promise<void>((r) => setTimeout(r, SAVE_CAP_MS))])
  const reload = async (): Promise<void> => {
    const pending = window.amadeus ? (await import('./amadeus/store/dbStore')).hasPendingLocalDbWrites : undefined
    if (pending?.()) {
      const { flushAllScopes } = await import('./amadeus/store/pageStore')
      await flushAllScopes(true)
    }
    if (editors) await editors
    // Another edit can arrive while a different editor is saving.
    if (pending?.()) return
    if (typeof viaHost === 'function') viaHost().catch(() => { if (!pending?.()) location.reload() })
    else location.reload()
  }
  void reload().catch(() => { /* Keep the page and its pending edits when saving cannot be confirmed. */ })
}

const SAVE_CAP_MS = 5000
