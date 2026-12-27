/** 两级导航里「列表 ↔ 主区」的整屏切换交给宿主来推(可选;Android,mobile/src/nativeSlide.ts)。
 *
 *  宿主先把整屏拍下来盖在最上面,页面在底下一步跳到新状态,再由系统同时推动快照和真页面。为此,画面不能在 store 翻转的那一刻
 *  就跟着变:快照拍完之前,壳要继续画旧状态。`leftVisible` 的调用方很多,所以不改它,只在它和样式之间插一层:
 *  `useShownLeft()` = 按住的旧值,没按住就是 store 的当前值。
 *
 *  系统返回手势(手指还按着的时候)走同一条路,多一步:页面在盖板底下先画成列表(按住 `true`),store 不动,位置由宿主
 *  按手势进度摆。成了才翻 store;取消则宿主先退回原位,页面在盖板底下画回主区,再撤盖板。见 `pageSlideBack`。
 *
 *  ⚠️ 没有宿主、宿主这会儿不接、拖拽落定、换 Space、宽屏、右侧面板开着:一律不按住,与没有这一层时是同一次渲染。
 *  ⚠️ 按住必须发生在 store 的同步通知里(早于 React 渲染)。放进 effect 就晚了:旧列表已经开始滑。 */
import { useEffect, useSyncExternalStore, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { listFirstNow } from './listFirst'
import { useWorkspace } from './singleColumnStore'
import { useSpaceStore } from './spaceRegistry'

/** open = 从列表进主区;back = 从主区回列表。 */
export type PageSlideDirection = 'open' | 'back'
export interface PageSlideHost {
  /** 这一下接不接。同步作答,没有副作用。 */
  ready(): boolean
  /** 拍下当前整屏并盖上。true = 盖板已上屏,页面可以在底下换状态了;false = 这一下不接,页面照旧走自己的过渡。 */
  capture(direction: PageSlideDirection, follow?: boolean): Promise<boolean>
  /** 页面已换好。滑完、盖板撤掉之后 resolve;跟手的那种被取消时,退回原位就 resolve,盖板还在(接着叫 `uncover`)。 */
  run(direction: PageSlideDirection): Promise<void>
  /** 取消之后:页面已画回旧状态。盖板撤掉之后 resolve。没有它 = 不接系统返回手势。 */
  uncover?(): Promise<void>
  /** 当前这次立即落定:撤盖板、位移归零。没有正在走的就是空操作。 */
  settle(): void
}

/** 拍照超过这么久没回音就不等了:点了不动比没有新动画更糟。 */
const CAPTURE_LIMIT_MS = 250

let host: PageSlideHost | null = null
let body: HTMLElement | null = null
let held: boolean | null = null
let sliding = false
let seq = 0
let last = false
/** 正跟着的那次系统返回手势;`commit` = 松手的结果,手指还按着就没有。 */
let follow: { commit?: boolean; refused: () => void } | null = null
let quiet = false // 换 Space 的那一拍里:布局整份重建,leftVisible 会跟着翻几下,都不是「进出主区」
const subs = new Set<() => void>()
const setHeld = (v: boolean | null): void => { if (held !== v) { held = v; subs.forEach((fn) => fn()) } }
const subscribeHeld = (fn: () => void): (() => void) => { subs.add(fn); return () => { subs.delete(fn) } }
const heldNow = (): boolean | null => held

/** 装 / 卸宿主。卸下时正在走的立即落定。 */
export function installPageSlideHost(next: PageSlideHost): () => void {
  host = next
  return () => { if (host === next) { stop(); host = null } }
}

/** 放开按住的状态、收掉正在走的那一次。之后画面就是 store 的当前值。 */
function stop(): void {
  if (held === null && !sliding) return
  seq++
  follow = null
  // 按住的是「列表」而 store 还在主区(手势没成):先画回去再放开过渡,不然它会自己滑一遍
  // (没按着时也要先算一次样式:画面可能刚在同一拍里换过,过渡一放开就把那一下当成动画)
  if (sliding) { if (held !== null) flushSync(() => setHeld(null)); void body?.offsetWidth }
  sliding = false
  body?.removeAttribute('data-slide')
  setHeld(null)
  host?.settle()
}

function takes(): boolean {
  if (!host || quiet || !body || body.hasAttribute('data-drag')) return false
  const shell = body.closest('.mb-shell')
  // 屏上画着的也得是两级导航(出宽屏那一刻 store 已经是窄的,壳还没重画);「应用」「我」盖着时这一层看不见
  if (!shell?.hasAttribute('data-list-first') || shell.hasAttribute('data-phone-page') || shell.getAttribute('data-native-sheet') === 'open') return false
  if (document.hidden || document.documentElement.hasAttribute('data-space-switch')) return false
  return listFirstNow() && !useWorkspace.getState().rightVisible && host.ready()
}

function onWorkspace(): void {
  const now = useWorkspace.getState().leftVisible
  if (now === last) return
  last = now
  const unused = held !== null // 快照还没用上就又翻了回去:画面从没变过,撤掉就是
  stop()
  if (unused || !takes()) return
  void slide(now)
}

/** 拍照,最多等 CAPTURE_LIMIT_MS。 */
async function covered(h: PageSlideHost, direction: PageSlideDirection, following?: boolean): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([h.capture(direction, following), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), CAPTURE_LIMIT_MS) })])
  } catch { return false } finally { clearTimeout(timer) } // 宿主坏了 = 这一下不接
}

async function slide(now: boolean): Promise<void> {
  const mine = ++seq
  const direction: PageSlideDirection = now ? 'back' : 'open'
  const h = host!
  setHeld(!now)
  const ok = await covered(h, direction)
  if (mine !== seq) return
  if (!ok) { stop(); return }
  try {
    body?.setAttribute('data-slide', '')
    sliding = true
    flushSync(() => setHeld(null))
    await h.run(direction)
  } catch (e) {
    console.error('[lcl] page slide failed:', e)
  } finally {
    if (mine === seq) stop()
  }
}

/** 手势成了:翻 store。`last` 先对上,这一下不再当成新的一次切换。 */
function commitBack(): void {
  last = true
  flushSync(() => useWorkspace.getState().toggleSidebar('left'))
}

async function followBack(f: NonNullable<typeof follow>): Promise<void> {
  const mine = ++seq
  const h = host!
  setHeld(false)
  const ok = await covered(h, 'back', true)
  if (mine !== seq) return
  if (!ok || f.commit === false) {
    stop()
    if (f.commit) commitBack() // 不再拍一次:页面自己滑过去
    else if (f.commit === undefined) f.refused()
    return
  }
  try {
    body?.setAttribute('data-slide', '')
    sliding = true
    flushSync(() => setHeld(true))
    if (f.commit) commitBack()
    await h.run('back')
    if (mine === seq && !f.commit) { flushSync(() => setHeld(null)); await h.uncover?.() }
  } catch (e) {
    console.error('[lcl] page slide failed:', e)
  } finally {
    if (mine === seq) stop()
  }
}

/** 系统返回手势「从主区回列表」交给宿主跟手(宿主自己收手势进度,这里只管页面画什么、store 何时翻)。 */
export const pageSlideBack = {
  /** 手势起手。false = 不接,调用方照旧用 drawerPreview;接了之后宿主又说拍不了 → `refused`,调用方那时改用它。 */
  begin(refused: () => void): boolean {
    if (follow || useWorkspace.getState().leftVisible || !host?.uncover) return false
    stop() // 上一次点按触发的还在滑:先落定
    if (!takes()) return false
    follow = { refused }
    void followBack(follow)
    return true
  },
  /** 松手,这一下返回成了。false = 没在跟(或已经被别的东西打断),调用方自己做这一下返回。 */
  commit(): boolean {
    if (!follow || follow.commit !== undefined) return false
    follow.commit = true
    if (sliding) commitBack()
    return true
  },
  /** 上一下返回已经松手、快照还没拍完时又来一下:先让上一下当场落定,新的这一下才按列表来算。 */
  finish(): void { if (follow?.commit && !sliding) { stop(); commitBack() } },
  /** 手势取消:宿主自己退回去,页面等它退完。 */
  cancel(): void { if (follow && follow.commit === undefined) follow.commit = false },
  /** 这一下改做别的 / App 退到后台:立即落定回主区。 */
  abort(): void { if (follow && !follow.commit) stop() },
}

/** 手势跟着的时候盖板底下画的是哪一层(true = 列表);没在跟 = null。原生顶栏和 Dock 跟着底下那一页走,所以认它。 */
export const followedLeft = (): boolean | null => (follow ? held : null)
/** 屏上此刻是不是列表那一层:手势跟着时按盖板底下画的算,store 要松手才翻。 */
export const listLevelNow = (): boolean => listFirstNow() && (followedLeft() ?? useWorkspace.getState().leftVisible)
export const subscribePageSlide = subscribeHeld

/** 壳挂一次:认下 `.mb-body`,开始看 `leftVisible`。 */
export function usePageSlide(bodyRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    body = bodyRef.current
    last = useWorkspace.getState().leftVisible
    let timer: ReturnType<typeof setTimeout> | undefined
    const offs = [
      useWorkspace.subscribe(onWorkspace),
      useSpaceStore.subscribe((s, p) => {
        if (s.activeSpaceId === p.activeSpaceId) return
        stop()
        quiet = true
        clearTimeout(timer)
        timer = setTimeout(() => { quiet = false }, 0)
      }),
    ]
    return () => { offs.forEach((off) => off()); stop(); clearTimeout(timer); quiet = false; body = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}

/** 画面上左侧列表开没开。样式(`.open` / `push-left` / `data-nav`)认它;「现在在哪一层」的逻辑照旧读 store。 */
export function useShownLeft(): boolean {
  const actual = useWorkspace((s) => s.leftVisible)
  return useSyncExternalStore(subscribeHeld, heldNow) ?? actual
}
