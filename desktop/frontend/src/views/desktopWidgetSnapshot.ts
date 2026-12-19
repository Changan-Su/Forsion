/** macOS 系统桌面小组件:快照怎么拼、多久发一次(纯逻辑,node 可测;发送见 desktopWidgetPublisher.tsx)。 */

export interface DesktopWidgetSnap { widgetId?: string; title: string; lines: string[] }

/** 标题带件数,最多 3 行待办名(纯文本,不带笔记正文);一项没有就写「清空了」那句。 */
export function buildTasksSnapshot(o: { title: string; names: string[]; empty: string; widgetId?: string }): DesktopWidgetSnap {
  const names = o.names.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const snap: DesktopWidgetSnap = { title: names.length ? `${o.title} · ${names.length}` : o.title, lines: names.length ? names.slice(0, 3) : [o.empty] }
  if (o.widgetId) snap.widgetId = o.widgetId
  return snap
}

/** 节流:第一份马上发,之后两次发送至少隔 gapMs;窗口里来的只留最后一份、窗口一到补发。内容没变不发。
 *  now() = 跳过节流立刻发(换账号 / 清空时用)。 */
export function createThrottle<T>(send: (v: T) => void, gapMs: number, clock: { now(): number; set(fn: () => void, ms: number): unknown; clear(h: unknown): void } = {
  now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}) {
  let last = -Infinity
  let lastKey: string | null = null
  let queued: { v: T } | null = null
  let timer: unknown = null
  const fire = (v: T): void => {
    const key = JSON.stringify(v)
    if (key === lastKey) return
    lastKey = key
    last = clock.now()
    send(v)
  }
  return {
    push(v: T): void {
      const wait = last + gapMs - clock.now()
      if (wait <= 0 && !timer) { fire(v); return }
      queued = { v }
      if (!timer) timer = clock.set(() => { timer = null; const q = queued; queued = null; if (q) fire(q.v) }, Math.max(0, wait))
    },
    now(v: T): void {
      if (timer) clock.clear(timer)
      timer = null
      queued = null
      fire(v)
    },
    cancel(): void { if (timer) clock.clear(timer); timer = null; queued = null },
  }
}
