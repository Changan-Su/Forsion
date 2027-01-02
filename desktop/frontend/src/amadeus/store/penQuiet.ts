/** 有没有笔、手指或鼠标正按着。画板存盘要在主线程解析、合并、序列化整块板,撞上正在画的一笔,
 *  那一笔就顿一下;drawingStore 的计时存盘用这里等到抬起并静下来再做。 */

/** 抬起后再静这么久才算停笔:连着写字时,两笔之间通常比这短。 */
export const QUIET_MS = 250
/** 一直不停笔:等满这么久,下一次抬起就做,不再等静下来。 */
export const PATIENCE_MS = 10_000
/** 等满这么久无论如何都做:抬起事件丢了,存盘也不能永远不发生。 */
export const LIMIT_MS = 20_000
const POLL_MS = 80

/** pointerId → pointerType */
const down = new Map<number, string>()
let lastUp = -Infinity
/** 用过笔。写字的手一直搭在屏上,手掌的触点不会抬起。 */
let penUsed = false

function press(e: PointerEvent): void {
  // 同类指针的第一个触点按下 = 之前那批都已离开,没收到抬起的在这里清掉
  if (e.isPrimary) for (const [id, type] of down) if (type === e.pointerType) down.delete(id)
  down.set(e.pointerId, e.pointerType)
  if (e.pointerType === 'pen') penUsed = true
}
function lift(e: PointerEvent): void {
  if (down.delete(e.pointerId)) lastUp = Date.now()
}
function move(e: PointerEvent): void {
  if (e.buttons === 0) lift(e)
}
function clear(): void {
  if (down.size) lastUp = Date.now()
  down.clear()
}

if (typeof window !== 'undefined') {
  const passive = { capture: true, passive: true }
  window.addEventListener('pointerdown', press, passive)
  window.addEventListener('pointerup', lift, passive)
  window.addEventListener('pointercancel', lift, passive)
  window.addEventListener('pointermove', move, passive)
  window.addEventListener('blur', clear)
}

export const penBusy = (waited = 0): boolean => {
  if (waited >= LIMIT_MS) return false
  if (waited < PATIENCE_MS) return down.size > 0 || Date.now() - lastUp < QUIET_MS
  return [...down.values()].some((type) => !penUsed || type !== 'touch')
}

/** 刚刚还有人在画,随时可能再落笔。 */
export const penLately = (): boolean => down.size > 0 || Date.now() - lastUp < PATIENCE_MS

const waiting = new Set<() => void>()
/** 叫醒所有正在等停笔的,让它们当场重看 `hurry`。切到后台后计时器会被限速,不能等下一次轮询。 */
export function wakePenQuiet(): void {
  for (const wake of [...waiting]) wake()
}

/** 等到停笔。`since` = 这次存盘从什么时候开始等;`hurry` 返回 true 就立刻放行(关画布、退出、Agent 要写)。 */
export async function penQuiet(since: number, hurry: () => boolean): Promise<void> {
  while (!hurry() && penBusy(Date.now() - since)) {
    await new Promise<void>((done) => {
      const wake = (): void => { clearTimeout(timer); waiting.delete(wake); done() }
      const timer = setTimeout(wake, POLL_MS)
      waiting.add(wake)
    })
  }
}
