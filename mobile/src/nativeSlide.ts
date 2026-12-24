/** 会话列表 ↔ 对话的整屏切换由系统推动(原生侧 NativeSlidePlugin.kt,页面侧的接缝 lcl/engine/pageSlide.ts)。
 *  试用:插件只在并装预览包里注册,别的包 `slideDriverOffered()` 为 false、宿主不装,切换照旧走页面自己的过渡。
 *  两种走法的每一次切换都由原生记一行(`adb logcat -s ForsionSlide`),页面自己推的那种由这里报起止时刻。 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { installPageSlideHost, nativeChromeState, useCommandStore, type PageSlideDirection } from '@lcl/engine'
import { reducedMotion } from '@lcl/engine/spring'
import { useFind } from '@/findInPage'
import { useQuickFind } from '@/quickFind'

export type SlideDriver = 'page' | 'system'
interface NativeSlidePlugin {
  /** 拍下整屏并盖上。`background` = 页面底色,新一帧来不及时垫在真页面那一侧。 */
  capture(o: { token: number; direction: PageSlideDirection; background: string; ms: number; follow: boolean }): Promise<{ ok: boolean; why?: string }>
  /** 页面已换好;滑完、盖板撤掉之后 resolve。 */
  run(o: { token: number }): Promise<void>
  /** 手势取消、页面已画回旧状态:新一帧就绪后撤盖板。 */
  uncover(o: { token: number }): Promise<void>
  settle(): Promise<void>
  /** 页面自己推的一次切换的起止(`performance.now()` 的时基换成墙上时钟,毫秒)。 */
  mark(o: { direction: PageSlideDirection; start: number; end: number }): Promise<void>
}

const plugin = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('NativeSlide') ? registerPlugin<NativeSlidePlugin>('NativeSlide') : null
const KEY = 'forsion_slide_driver'
/** 状态推送最多等这么久:原生那边等新一帧还有自己的上限,到点就先起跑。 */
const CHROME_LIMIT_MS = 80

export const slideDriverOffered = (): boolean => !!plugin
export function slideDriver(): SlideDriver {
  if (!plugin) return 'page'
  try { return localStorage.getItem(KEY) === 'page' ? 'page' : 'system' } catch { return 'system' }
}
export function setSlideDriver(v: SlideDriver): void {
  try { localStorage.setItem(KEY, v) } catch { /* 存不下就只在缺省值上 */ }
}

let shot: Promise<unknown> | null = null
/** 快照拍完之前,新状态的原生栏不能推出去(会被拍进旧页的快照里)。没在拍就是 null。 */
export const slideCapturing = (): Promise<unknown> | null => shot

const cssMs = (v: string): number => { const n = parseFloat(v); return Number.isFinite(n) ? (v.trim().endsWith('ms') ? n : n * 1000) : 340 }

/** `chromeSent` = 到此刻为止排着的原生栏状态都送到了。 */
export function installNativeSlide(chromeSent: () => Promise<void>): void {
  if (!plugin) return
  let token = 0
  const chromeIn = (): Promise<unknown> => Promise.race([chromeSent(), new Promise((r) => setTimeout(r, CHROME_LIMIT_MS))])
  installPageSlideHost({
    // 整页浮层占着顶栏、搜索 / 命令面板 / 查找条开着:切换时它们也在收,各走各的淡出,不拍进快照
    ready: () => slideDriver() === 'system' && !reducedMotion() && nativeChromeState()?.mode === 'shell'
      && !useQuickFind.getState().open && !useCommandStore.getState().paletteOpen && !useFind.getState().open,
    async capture(direction, follow) {
      const shell = document.querySelector('.mb-shell')
      const style = shell ? getComputedStyle(shell) : null
      const asked = plugin.capture({ token: ++token, direction, background: style?.backgroundColor ?? '', ms: cssMs(style?.getPropertyValue('--mb-dur') ?? ''), follow: !!follow })
      const mine = shot = asked.catch(() => {})
      try { return (await asked).ok } finally { if (shot === mine) shot = null }
    },
    async run() {
      const mine = token
      await chromeIn()
      await plugin.run({ token: mine })
    },
    async uncover() {
      const mine = token
      await chromeIn()
      await plugin.uncover({ token: mine })
    },
    settle() { shot = null; void plugin.settle().catch(() => {}) },
  })

  // 仪器:页面自己推的那种。只认点按触发的整屏切换,拖拽松手后的那一段(内联 transition)不算。
  const wall = (e: Event): number => Date.now() - (performance.now() - e.timeStamp)
  let start = 0
  const main = (e: TransitionEvent): HTMLElement | null => {
    const el = e.target as HTMLElement | null
    return e.propertyName === 'transform' && el?.classList?.contains('mb-main') && el.closest('.mb-shell[data-list-first]') ? el : null
  }
  document.addEventListener('transitionstart', (e) => { const el = main(e); if (el) start = el.style.transition ? 0 : wall(e) })
  document.addEventListener('transitionend', (e) => {
    const el = main(e)
    if (!el || !start) return
    const direction = el.closest<HTMLElement>('.mb-shell')?.dataset.nav === 'list' ? 'back' : 'open'
    void plugin.mark({ direction, start, end: wall(e) }).catch(() => {})
    start = 0
  })
}
