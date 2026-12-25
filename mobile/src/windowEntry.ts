import './legacyZoom' // 先于一切取矩形的代码
import { Capacitor, registerPlugin } from '@capacitor/core'

// LCL selects its Space and layout storage keys at module evaluation time. Establish the
// native task identity before importing any application code, including on WebView reload.
async function start(): Promise<void> {
  if (Capacitor.getPlatform() === 'android') {
    const shortcuts = registerPlugin<{ windowInfo(): Promise<{ space?: string }> }>('SpaceShortcuts')
    const { space } = await shortcuts.windowInfo()
    if (space) {
      const url = new URL(location.href)
      url.searchParams.set('window', 'detached')
      url.searchParams.set('space', space)
      url.searchParams.set('id', `space-${space}`)
      history.replaceState(history.state, '', url)
    }
  }
  await import('./main')
}

void start()
