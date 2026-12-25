/** 会话列表 ↔ 对话的整屏切换由安卓系统推动(原生侧 NativeSlidePlugin.kt,页面侧的接缝 lcl/engine/pageSlide.ts)。
 *  没有这个原生插件的地方(iOS、网页版)不装宿主;原生这一下不接(拍不了屏、键盘弹着、系统关了动画、开着读屏……)时
 *  `capture` 回 false。两种情况切换都走页面自己的过渡。 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { installPageSlideHost, nativeChromeState, useCommandStore, useSpaceStore, useWorkspace, type PageSlideDirection } from '@lcl/engine'
import { reducedMotion } from '@lcl/engine/spring'
import { accountChip } from '@/services/accountChip'
import { useFind } from '@/findInPage'
import { useQuickFind } from '@/quickFind'

interface NativeSlidePlugin {
  /** 拍下整屏并盖上。`background` = 页面底色,新一帧来不及时垫在真页面那一侧;回列表时改垫离开那一刻的列表画面,
   *  `look` 变了那张就不用。 */
  capture(o: { token: number; direction: PageSlideDirection; background: string; look: string; ms: number; follow: boolean }): Promise<{ ok: boolean; why?: string }>
  /** 页面已换好;滑完、盖板撤掉之后 resolve。 */
  run(o: { token: number }): Promise<void>
  /** 手势取消、页面已画回旧状态:新一帧就绪后撤盖板。 */
  uncover(o: { token: number }): Promise<void>
  /** 页面自己回到了列表(没经过原生):那张列表画面可以扔了。 */
  forget(): Promise<void>
  settle(): Promise<void>
}

/** 状态推送最多等这么久:原生那边等新一帧还有自己的上限,到点就先起跑。 */
const CHROME_LIMIT_MS = 80

let shot: Promise<unknown> | null = null
/** 快照拍完之前,新状态的原生栏不能推出去(会被拍进旧页的快照里)。没在拍就是 null。 */
export const slideCapturing = (): Promise<unknown> | null => shot

const cssMs = (v: string): number => { const n = parseFloat(v); return Number.isFinite(n) ? (v.trim().endsWith('ms') ? n : n * 1000) : 340 }

/** 列表那一层长什么样由什么决定:哪个 Space、谁的账号、外观、语言;`visit` = 第几次从列表进对话,拍下的画面只给同一次的返回用。 */
const look = (background: string, visit: number): string => {
  const root = document.documentElement
  return JSON.stringify([visit, useSpaceStore.getState().activeSpaceId, accountChip()?.label, background, root.lang,
    ...['data-mode', 'data-skin', 'data-bg', 'data-theme', 'data-glass', 'class', 'style'].map((k) => root.getAttribute(k))])
}

/** `chromeSent` = 到此刻为止排着的原生栏状态都交给桥了。 */
export function installNativeSlide(chromeSent: () => Promise<void>): void {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('NativeSlide')) return
  const plugin = registerPlugin<NativeSlidePlugin>('NativeSlide')
  let token = 0
  let visit = 0
  let left = useWorkspace.getState().leftVisible
  let forgetting: ReturnType<typeof setTimeout> | undefined
  useWorkspace.subscribe(({ leftVisible }) => {
    if (leftVisible === left) return
    left = leftVisible
    clearTimeout(forgetting)
    // 等一会儿再扔:这一下返回可能正由原生推着,要用它
    if (left) forgetting = setTimeout(() => { void plugin.forget().catch(() => {}) }, 2000)
    else visit++
  })
  const chromeIn = (): Promise<unknown> => Promise.race([chromeSent(), new Promise((r) => setTimeout(r, CHROME_LIMIT_MS))])
  installPageSlideHost({
    // 整页浮层占着顶栏、搜索 / 命令面板 / 查找条开着:切换时它们也在收,各走各的淡出,不拍进快照
    ready: () => !reducedMotion() && nativeChromeState()?.mode === 'shell'
      && !useQuickFind.getState().open && !useCommandStore.getState().paletteOpen && !useFind.getState().open,
    async capture(direction, follow) {
      const shell = document.querySelector('.mb-shell')
      const style = shell ? getComputedStyle(shell) : null
      const background = style?.backgroundColor ?? ''
      const asked = plugin.capture({ token: ++token, direction, background, look: look(background, visit), ms: cssMs(style?.getPropertyValue('--mb-dur') ?? ''), follow: !!follow })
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
}
