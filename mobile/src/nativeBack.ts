/** 系统返回手势「走到哪了」与「再返回一次退出」的提示(原生侧 NativeBackPlugin.kt;iOS = NativeBackPlugin.swift,只有手势和让边)。
 *
 *  一下返回做什么仍由 MobileRoot 那条链决定(Capacitor 的 backButton)。这里只补那个事件带不了的东西:
 *  · 手指还按着的时候手势走到哪 —— Android 14 起系统才告诉 App;更早的系统和返回键从不报,那里一下返回就是松手时的
 *    一个事件,和以前一样。所以这是在同一个结果上加的跟手,不是另一套行为。
 *  · 把画布所在的左右边让给笔画(什么时候让、让哪一段见 boardEdge.ts)。Android 10 起才有,更早的系统上是空操作。
 *  · 一条系统 Toast。所有 Android 版本都有,所以「主页上再返回一次才退出」在哪台手机上都一样。
 *  浏览器 / 没有这个插件的旧原生壳:这几样都没有,`exitHint` 返回 false,调用方照旧直接退。 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { registerMessages, translate } from '@/i18n'
import type { EdgeBands } from './boardEdge'

registerMessages({
  'mobile.back.exitHint': { zh: '再返回一次退出', en: 'Go back again to exit' },
})

/** `commit` 只有 iOS 报:那里没有系统返回,松手成了也由这个事件说(安卓走 Capacitor 的 backButton)。
 *  `elsewhere` 不是手势:手指落在了页面之外(原生顶栏),页面自己收不到这一下。所有 Android 版本都报。 */
export interface BackGesture { phase: 'start' | 'progress' | 'cancel' | 'commit' | 'elsewhere'; edge?: 'left' | 'right'; x?: number }
interface NativeBackPlugin {
  hint(o: { text: string }): Promise<void>
  edges(o: EdgeBands): Promise<void>
  addListener(event: 'gesture', cb: (e: BackGesture) => void): Promise<PluginListenerHandle>
}

const plugin = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('NativeBack') ? registerPlugin<NativeBackPlugin>('NativeBack') : null

/** 安卓的系统接管返回手势时会给页面发 touchcancel;iOS 的 WKWebView 不发,那根手指在页面里接着拖,
 *  页内横滑和这一下返回会各退一步。所以手势一起手就替系统补发,后面的移动和抬手由收到取消的那一方自己忽略。 */
let touched: EventTarget | null = null
if (plugin && Capacitor.getPlatform() === 'ios') {
  window.addEventListener('touchstart', (e) => { touched = e.target }, { capture: true, passive: true })
}
const voidTouch = (): void => {
  touched?.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true }))
  touched = null
}

/** 订阅手势过程;没有原生宿主时是空操作。返回值取消订阅。 */
export function onBackGesture(cb: (e: BackGesture) => void): () => void {
  if (!plugin) return () => {}
  const sub = plugin.addListener('gesture', (e) => {
    if (e.phase === 'start') voidTouch()
    cb(e)
  })
  return () => { void sub.then((h) => h.remove()).catch(() => {}) }
}

/** 弹「再返回一次退出」。弹不了(没有原生宿主)→ false。 */
export function exitHint(): boolean {
  if (!plugin || Capacitor.getPlatform() !== 'android') return false
  void plugin.hint({ text: translate('mobile.back.exitHint') }).catch(() => {})
  return true
}

/** 左右边的这几段让给页面,不当系统返回;空 = 全收回。 */
export function yieldEdges(bands: EdgeBands): void {
  void plugin?.edges(bands).catch(() => {})
}
