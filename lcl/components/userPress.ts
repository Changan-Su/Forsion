/**
 * 只认真人按下去的那一下。插件和宿主在同一个页面里,`button.click()`、自己造的事件、从节点上取出 React 的 onClick 直接调,
 * 都能「点」到宿主的按钮;会花钱或会放宽权限的按钮用这里的写法,那几种一律不算。
 *
 * 必须一直成立:处理函数只在「浏览器此刻正把用户的一次真点击派给这颗按钮」时跑。为此:
 * - 监听挂在原生事件上,不走 React 的 onClick:React 把处理函数留在 DOM 节点上,脚本取得出来、塞一个假事件直接调。
 *   键盘按出来的点击(空格)浏览器也标成真的。
 * - 监听函数本身脚本也拿得到(先包一层 addEventListener,或把 ref 叫到自己的对象上),所以它不信传进来的事件:
 *   是不是真的、是不是点击、正派给谁,都用浏览器自己的取值函数读。
 * - 组件的 props 和 hook 里的值脚本都取得到(React 把整棵组件树挂在节点上),所以处理函数离了那一下就不动;
 *   会出事的函数要是放在 props 里往下传,它自己也要先问一声 duringUserPress()。
 * - 真的点击也可能不是冲着这颗按钮来的:别处放一个 `<label for>` 指着它,点那行字按钮就收到一次真点击;脚本把焦点挪过来,用户正好按空格也是。
 *   所以还要看点击之前的那一下(按下 / 松开鼠标、按键)是不是落在按钮上,焦点是不是用户自己挪来的(Tab 或点击)。
 *   没有「之前那一下」的照收:读屏软件按按钮时页面收不到鼠标和按键。
 *
 * 认不出来的:按钮被改了样子、盖住、藏起来,或者被换绑到别的东西上,等用户自己去点。
 */
import { useEffect, useState } from 'react'

/** 事件上的值用浏览器自己的取值函数读,页面一打开就留好:脚本能在真事件上盖一个同名的假值,也能照着 Event 捏一个对象,这样读都不认。 */
const { apply } = Reflect
function native<T>(from: object, name: string): (event: Event) => T {
  const get = Object.getOwnPropertyDescriptor(from, name)?.get
  return (event) => (get ? apply(get, event, []) : (event as never)[name]) as T
}
const trusted = native<boolean>(new Event('x'), 'isTrusted'), typeOf = native<string>(Event.prototype, 'type')
const targetOf = native<EventTarget | null>(Event.prototype, 'currentTarget'), timeOf = native<number>(Event.prototype, 'timeStamp')
export const isUserPress = (event: Event): boolean => {
  try { return event instanceof Event && !!trusted(event) } catch { return false }
}

interface Input { path: EventTarget[]; key: string; at: number }
/** 最近一次真的按下 / 松开鼠标(手指),或按了空格、回车、Tab。 */
let last: Input | null = null
const NEAR_MS = 1000
if (typeof window !== 'undefined') {
  const note = (e: Event): void => {
    const key = e instanceof KeyboardEvent ? e.key : ''
    if (e.isTrusted && ['', ' ', 'Enter', 'Tab'].includes(key)) last = { path: e.composedPath(), key, at: e.timeStamp }
  }
  for (const type of ['pointerdown', 'pointerup', 'keydown', 'keyup']) window.addEventListener(type, note, { capture: true, passive: true }) // 最先听到,页面里别的脚本拦不住
}
const justBefore = (event: Event): Input | null => (last && timeOf(event) - last.at < NEAR_MS ? last : null)

interface Press { ref(next: HTMLElement | null): void; keep(handler: () => void): void }
/** 正被真按着的是哪一颗。 */
let pressing: Press | null = null
/** 此刻是不是正在处理用户真按下去的那一下。只在 useUserPress 的处理函数同步跑着的时候是 true,第一个 await 之后就不是了。 */
export const duringUserPress = (): boolean => pressing !== null

function createPress(): Press {
  let el: HTMLElement | null = null, handler = (): void => {}
  let byUser = false, away = false // away = 整个窗口失去焦点,按钮还是当前那个;回来时不算重新得到焦点
  const on = {
    click(event: Event): void {
      // currentTarget 只在派发的当口才有:这一条也挡住把旧的真点击拿来重放
      if (!el || !isUserPress(event) || typeOf(event) !== 'click' || targetOf(event) !== el) return
      const before = justBefore(event)
      if (before && (!before.path.includes(el) || (before.key && !byUser))) return
      pressing = press
      try { handler() } finally { pressing = null }
    },
    focus(event: Event): void {
      const before = justBefore(event)
      if (!away) byUser = !!before && (before.key === 'Tab' || before.path.includes(el!))
      away = false
    },
    blur(): void { away = !!el && el.ownerDocument.activeElement === el },
  }
  const press: Press = {
    ref(next) {
      for (const [type, f] of Object.entries(on)) el?.removeEventListener(type, f)
      el = next; byUser = away = false
      for (const [type, f] of Object.entries(on)) el?.addEventListener(type, f)
    },
    keep(next) { handler = next },
  }
  return press
}

/** 挂在按钮的 ref 上;handler 总是最近一次渲染的那个。 */
export function useUserPress(handler: () => void): (el: HTMLElement | null) => void {
  const [press] = useState(createPress)
  useEffect(() => { press.keep(() => { if (pressing === press) handler() }) }) // 只认按着自己:别颗按钮的那一下不能拿来用
  return press.ref
}
