// Load the common UI runtimes without initializing any workspace stores.
import 'react-dom/client'
import { prepareTanguCode } from './coreTangu/compile'

function preload(module: HTMLMetaElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'modulepreload'
    link.href = module.content
    link.onload = () => resolve()
    link.onerror = () => reject(new Error('Window module unavailable'))
    document.head.append(link)
  })
}

// Workspace modules capture window identity, Space and storage keys when
// evaluated. Only parse them until the main process assigns a real window.
async function start(): Promise<void> {
  if (new URLSearchParams(location.search).get('window') === 'standby') {
    if (!window.tangu?.activateStandby) return
    const modules = document.querySelectorAll<HTMLMetaElement>('meta[name="desktop-module"]')
    await Promise.all([
      ...Array.from(modules, preload),
      window.tangu.standbySource?.().then(async (source) => {
        if (source) {
          prepareTanguCode(source)
          const shared = document.querySelectorAll<HTMLMetaElement>('meta[name="desktop-shared-module"]')
          await Promise.all(Array.from(shared, preload))
        } else {
          const module = document.querySelector<HTMLMetaElement>('meta[name="desktop-tangu-module"]')
          if (module) await preload(module)
        }
      }),
    ])
    document.documentElement.dataset.standby = 'ready'
    const query = await window.tangu.activateStandby()
    // Reloads, undo journals and cross-window locks must use the same path as
    // a cold window. The dev server serves the app from its root.
    const entry = new URL(location.protocol === 'file:' ? 'index.html' : './', location.href)
    entry.search = query
    history.replaceState(null, '', entry)
    delete document.documentElement.dataset.standby
  }
  try { document.documentElement.dataset.flat = localStorage.getItem('forsion_theme_flat') === '1' ? '1' : '0' } catch { /* optional */ }
  await import('./main')
}

void start().catch((error) => {
  console.error('[win] standby failed', error)
  window.tangu?.standbyFailed?.()
})
