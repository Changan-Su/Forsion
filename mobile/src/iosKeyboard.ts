/** The iOS keyboard, told to the page the way Android's shell tells it (keyboardRise.ts).
 *
 *  @capacitor/keyboard (resize: native) has the same timing as the Android shell: the page keeps its height until the
 *  keyboard has arrived and is then made shorter in one step; going away, it grows at the keyboard's first frame. So the
 *  message box and the editor's bar ride with the keyboard by the same code. The plugin is reached through
 *  registerPlugin, not imported: the web build reuses this folder and has no such package. */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { installKeyboardRise, keyboardRise } from './keyboardRise'

interface KeyboardPlugin {
  addListener(event: 'keyboardWillShow' | 'keyboardWillHide', cb: (e: { keyboardHeight?: number }) => void): Promise<unknown>
}
/** UIKit's own duration for the keyboard; the plugin does not pass it on. */
const MS = 250

/** Height of the home indicator's strip, px. The bars stand above it, and it is gone once the keyboard covers it. */
function homeIndicator(): number {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;height:env(safe-area-inset-bottom)'
  document.documentElement.appendChild(probe) // outside <body>, whose zoom would scale it
  const h = probe.getBoundingClientRect().height
  probe.remove()
  return h
}

let shown = false
const watchers = new Set<() => void>()
const setShown = (next: boolean): void => {
  if (next === shown) return
  shown = next
  document.documentElement.toggleAttribute('data-ios-keyboard', shown)
  watchers.forEach((fn) => fn())
}
/** The keyboard is up in the iOS app; always false elsewhere. The dock goes away meanwhile, as on Android. */
export const iosKeyboardShown = (): boolean => shown
export function subscribeIosKeyboard(fn: () => void): () => void { watchers.add(fn); return () => { watchers.delete(fn) } }

let installed = false
export function installIosKeyboard(): void {
  if (installed || Capacitor.getPlatform() !== 'ios' || !Capacitor.isPluginAvailable('Keyboard')) return
  installed = true
  installKeyboardRise()
  const plugin = registerPlugin<KeyboardPlugin>('Keyboard')
  let strip = 0
  let up = 0 // how much of the page the keyboard already takes: switching to emoji only moves the difference
  void plugin.addListener('keyboardWillShow', (e) => {
    if (!up) strip = homeIndicator()
    const next = Math.max(0, (e.keyboardHeight ?? 0) - strip)
    keyboardRise({ rise: next - up, ms: MS })
    up = next
    setShown(next > 0)
  })
  void plugin.addListener('keyboardWillHide', () => { up = 0; keyboardRise({ rise: 0, ms: MS }); setShown(false) })
}
