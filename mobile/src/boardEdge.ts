/** 在白板上贴着屏幕左右边起笔,不当成系统返回。
 *
 *  开着手势导航的安卓把贴边的横滑收走当返回:页面只收到一两个 pointermove 就被 pointercancel,网页层拦不住。两件事:
 *  · 让边:画图工具激活时(Xuan 在宿主元素上写 `data-draws`),把画布所在的那一段左右边报给原生
 *    (NativeBackPlugin.kt 的 `edges` → setSystemGestureExclusionRects),那一段的横滑不再是返回。
 *  · 兜底:系统每条边最多让 200dp,Android 10 以下没有这个接口。让不出来的地方,笔画照旧被系统打断,但那一下返回
 *    不离开白板(`holdsBack`)。它只看页面自己收到的触摸,所有 Android 版本走同一条路。
 *
 *  ⚠️ 返回事件到的时候笔画早已被取消(取消在手指划出十几像素时,返回在松手时),不能问「现在有没有在画」。认的是:
 *     从画布的边上落下、以取消收尾、之后没有新的落点、也没过 CANCELLED_TTL。画布上还没抬起的笔画(笔在写、手指碰了边)也算。原生顶栏上的落点页面收不到,由原生补报(`touchElsewhere`)。
 *  ⚠️ 工具岛两侧留着十来像素的画布,从那里侧滑仍要是返回:贴边的一行只要在 EDGE 之内碰到别的东西,整行都不算画布。 */

const HOST = '.amx-boardhost[data-draws]'
/** 系统认返回的边有多宽(dp;WebView 视口的 1px = 1dp)。灵敏度调到最高约 40。原生侧的矩形同宽。 */
const EDGE = 48
/** 系统给每条边的上限(dp)。超出的部分由系统挑着丢,所以这里自己挑好再报。 */
const LIMIT = 200
/** 隔多高探一行。一次测量是几百次命中测试,探得更密会占掉写字的帧。 */
const STEP = 16
/** 被取消的笔画算数多久(ms)。返回在松手时才到,手指通常不到一秒就松;放弃的手势在 Android 13 及更早没有通知,
 *  手掌误触也会以取消收尾,不设时限的话,很久以后按一下返回键会被白吞掉。Android 14 起手势开始时就已问过,不受它限制。 */
const CANCELLED_TTL = 5000

export type Side = 'left' | 'right'
/** 占视口高度的比例:原生按 WebView 的实际高度换算,不受页面缩放和密度影响。 */
export interface EdgeBand { top: number; bottom: number }
export type EdgeBands = Record<Side, EdgeBand[]>
interface Contact { type: string; draws: boolean; edge: boolean; cancelledAt: number | null }

/** 可以让出去的行 → 最多 LIMIT 高的一段,尽量以 `around` 为中心;中间被挡住的行挖掉。单位 px。 */
export function pickBands(rows: number[], around: number): Array<[number, number]> {
  if (!rows.length) return []
  const first = rows[0], last = rows[rows.length - 1] + STEP
  const from = Math.max(first, Math.min(around - LIMIT / 2, last - LIMIT))
  const to = from + LIMIT
  const out: Array<[number, number]> = []
  for (const y of rows) {
    const a = Math.max(y, from), b = Math.min(y + STEP, to)
    if (b <= a) continue
    const prev = out[out.length - 1]
    if (prev && prev[1] === a) prev[1] = b
    else out.push([a, b])
  }
  return out
}

/** 装上;返回值拆掉。`send` 把要让的段交给原生(空 = 全收回),`onScreenChange` 在换页、开关面板时叫。 */
export function installBoardEdge(send: (bands: EdgeBands) => void, onScreenChange: (cb: () => void) => () => void): {
  /** 这一下返回该留在白板上 */
  holdsBack(): boolean
  /** 这一下返回已经收尾(完成或放弃):被取消的那几笔不再算数 */
  settle(): void
  /** 手指落在了页面之外(原生顶栏) */
  touchElsewhere(): void
  dispose(): void
} {
  const contacts = new Map<number, Contact>()
  /** 上一笔从哪一行起的:字一行行往下写,让出去的那一段跟着走 */
  let lastY: number | null = null
  let sent = ''
  let frame = 0
  let late: ReturnType<typeof setTimeout> | undefined
  let tick: ReturnType<typeof setInterval> | undefined

  const onCanvas = (el: Element | null): boolean => el?.tagName === 'CANVAS' && !!el.closest(HOST)
  const rowIsCanvas = (side: Side, y: number): boolean =>
    y >= (parseFloat(document.body.style.getPropertyValue('--nc-top')) || 0) &&
    [2, EDGE / 2, EDGE - 1].every((x) => onCanvas(document.elementFromPoint(side === 'left' ? x : window.innerWidth - 1 - x, y)))

  /** 手指或笔还在屏上:这时不量,免得卡住正在写的一笔,抬起时会再量 */
  const touching = (): boolean => [...contacts.values()].some((c) => c.cancelledAt === null)
  const measure = (): void => {
    if (touching()) return
    const h = window.innerHeight
    const bands: EdgeBands = { left: [], right: [] }
    if (h > 0 && document.querySelector(HOST)) {
      for (const side of ['left', 'right'] as const) {
        const rows: number[] = []
        for (let y = 0; y + STEP <= h; y += STEP) if (rowIsCanvas(side, y + STEP / 2)) rows.push(y)
        const around = lastY ?? (rows.length ? (rows[0] + rows[rows.length - 1] + STEP) / 2 : 0)
        bands[side] = pickBands(rows, around).map(([a, b]) => ({ top: a / h, bottom: b / h }))
      }
    }
    const key = JSON.stringify(bands)
    if (key !== sent) { sent = key; send(bands) }
    // 让着边的时候每秒核一次:画布可能不经手指就被盖住(弹出的浮层、设置页)。没让边就不跑。
    const on = bands.left.length + bands.right.length > 0
    if (on && !tick) tick = setInterval(measure, 1000)
    else if (!on && tick) { clearInterval(tick); tick = undefined }
  }
  /** 下一帧量一次,过渡动画走完再量一次 */
  const soon = (): void => {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure() })
    clearTimeout(late)
    late = setTimeout(measure, 450)
  }
  const dropCancelled = (): void => { for (const [id, c] of contacts) if (c.cancelledAt !== null) contacts.delete(id) }

  const down = (e: PointerEvent): void => {
    dropCancelled()
    // 新的一轮触摸:同类指针的旧记录都过期了(笔在写时手掌落下,笔那一条留着)
    if (e.isPrimary) for (const [id, c] of contacts) if (c.type === e.pointerType) contacts.delete(id)
    const side: Side | null = e.clientX < EDGE ? 'left' : e.clientX > window.innerWidth - EDGE ? 'right' : null
    const draws = onCanvas(e.target as Element | null) && (!side || rowIsCanvas(side, e.clientY))
    contacts.set(e.pointerId, { type: e.pointerType, draws, edge: !!side, cancelledAt: null })
    if (draws) lastY = e.clientY
  }
  const up = (e: PointerEvent): void => { contacts.delete(e.pointerId); soon() }
  const cancel = (e: PointerEvent): void => {
    const c = contacts.get(e.pointerId)
    // 从画布中间起的笔不会是返回手势;它被取消另有原因(手掌、锁屏),不能留着吃掉后面一下返回
    if (c?.draws && c.edge) c.cancelledAt = Date.now()
    else contacts.delete(e.pointerId)
    soon()
  }
  const hidden = (): void => { if (document.hidden) contacts.clear() }

  window.addEventListener('pointerdown', down, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', cancel, true)
  window.addEventListener('keyup', soon, true)
  window.addEventListener('resize', soon)
  document.addEventListener('visibilitychange', hidden)
  // 只盯这一个属性(换工具、白板刚打开时引擎报出当前工具),不盯节点增删
  const tool = new MutationObserver(soon)
  tool.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-draws'] })
  const offScreen = onScreenChange(soon)
  send({ left: [], right: [] }) // 页面重载后原生那边可能还留着上一份
  soon()

  return {
    holdsBack: () => [...contacts.values()].some((c) => c.draws && (c.cancelledAt === null || Date.now() - c.cancelledAt < CANCELLED_TTL)),
    settle: dropCancelled,
    touchElsewhere: dropCancelled,
    dispose() {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('keyup', soon, true)
      window.removeEventListener('resize', soon)
      document.removeEventListener('visibilitychange', hidden)
      tool.disconnect(); offScreen()
      cancelAnimationFrame(frame); clearTimeout(late); clearInterval(tick)
      send({ left: [], right: [] })
    },
  }
}
