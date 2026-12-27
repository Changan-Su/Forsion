/**
 * 界面锚点的引擎(插件拓展方案 4.2 第二圈;第 1 期第 4 步由草稿 PR #1034 的原型转正):拓展指着原插件视图里现成的一块,
 * 宿主把它的东西放进去,原插件把界面整块重画后再放回去,拓展停用时摘干净。
 *
 * 这一层只管一个视图根里的 DOM,不认识插件、挂接表和开关:登记、状态、出错归因、跨打开次数的记账在 view.ts。
 * 引擎在一个视图挂上时由 view.ts 建,卸下时 close()。
 *
 * 规矩(方案 4.2、第五节检查第 10 / 11 条、第八节 11-28 那几条;都是原型定下来的,别改回):
 *  - 只在视图根里找。拓展加进去的东西(带 data-forsion-addon 的容器)不算锚点,不进 text(),也不触发 on()。
 *  - 原插件重画后重新挂;同一个(拓展, 挂件 id)只有一份,再登记一次 = 换掉旧的,旧的撤销函数作废。
 *  - 宿主自己的写入不触发再处理:写完当场 takeRecords;拓展改自己容器里的东西也不算原插件的变化。
 *  - 一轮变化在 MutationObserver 的那一次回调里处理完(不推到 setTimeout / rAF:那会先画出一帧没按钮的界面,
 *    隐藏窗口里还会被节流)。
 *  - 摆对了的一轮零写入。按「同一目标 + 同一位置」整组比对,不逐个问「我是不是最后一个」——
 *    那样两个挂在末尾的会互相抢位、永远打转。
 *  - 同一位置上几个挂件按 (order, 拓展登记先后, 挂件的 sortKey —— 缺省是登记先后) 排,重画多少次都不变;
 *    宿主给 insert 传 sortKey(它那边的登记先后),撤下再挂回去也排回原位。
 *  - 指到多处只挂第一处(文档顺序),hooks() 里写明匹配到几处。
 *  - on() 的回调由宿主调用并 try/catch,出错带着拓展 id 和挂件 id 报出来;只听不拦:
 *    stopPropagation / preventDefault 换成空操作(在捕获阶段先于原插件拿到事件,不拦的话拓展能掐掉原插件自己的处理)。
 *  - 撤销摘干净:容器、根上的监听、观察器。
 *  - 这一次打开里没出现 = 「还没出现」,不算错。「没对上」按「打开次数」算,不按处理轮数(12-05 用户定):翻面才出现的
 *    评分区在每次没翻面的重画里都不在,按轮数数必然误报。在当前原插件版本下见到过一次的锚点,以后不再算「没对上」。
 *  - 原插件把容器复制了一份(innerHTML += …、cloneNode)时,副本不是宿主管的,每轮摘掉。
 *  - on() 的匹配和 insert 同一套(:scope 指视图根,视图根自己不算,指到多处只认第一处);async 回调的错也报。
 *  - watch 只看那一块在不在:同一视图开着两份时 insert 的元素只能在一份里,别的几份靠它数「见没见到」。
 *  - close() 记账前再看一眼此刻的 DOM(原插件刚画出来、观察器还没回调的也算见到)。
 *  - 硬闸:同一(拓展, 挂件 id)在一个任务里被重新挂超过 loopLimit 次 = 跟原插件打起来了(原插件一看到外来节点就重画),
 *    只停这一条并报错,不连累原插件和别的挂件;这一次打开里再登记同一个 id 仍是停着的。
 *  - onError 在一轮处理完之后才回调(回调里 close / 撤销不会和这一轮打架)。
 *
 * 已知做不到:`:has()` 这类选择器会拿拓展的节点参与匹配;只听不拦只是防误用,不是沙箱
 * (拓展和原插件同一个 JS 环境);硬闸分不清是哪个挂件招的,只停超限里最后登记的那个。
 */

export type AnchorPosition = 'start' | 'end' | 'before' | 'after'
/** pending = 还没出现;attached = 挂着 / 听着;unmatched = 没对上;stopped = 宿主停了这一条(见 reason) */
export type AnchorState = 'pending' | 'attached' | 'unmatched' | 'stopped'
export type AnchorErrorKind = 'callback' | 'selector' | 'loop' | 'blocked'

export interface AnchorError {
  owner: string
  id: string
  kind: AnchorErrorKind
  point?: boolean
  error: unknown
}

export interface AnchorHookStatus {
  owner: string
  id: string
  /** watch = 只看那一块在不在(同一视图开着两份时,insert 的元素只能放进一份,别的几份用它数「见没见到」) */
  kind: 'insert' | 'on' | 'watch'
  selector: string
  state: AnchorState
  /** 视图里现在匹配到几处(insert 只挂第一处,按文档顺序) */
  matches: number
  /** insert:宿主把容器放进去的次数,含第一次 */
  placements: number
  /** 这次打开里连着几轮没找到 / 最长连着几轮没找到(只做观测,不据此判「没对上」) */
  missRun: number
  maxMissRun: number
  reason?: AnchorErrorKind
}

export interface AnchorStats {
  /** MutationObserver 回调次数 */
  callbacks: number
  /** 真正做了处理的轮数(含登记时那一轮) */
  passes: number
  /** 宿主写 DOM 的次数(按容器计:放入、挪位、摘掉) */
  writes: number
  /** 宿主写完当场丢掉的自家变化记录条数 */
  dropped: number
  /** 只涉及拓展自己节点、因此没处理的回调 */
  ignored: number
}

export interface AnchorHistoryRecord {
  /** 连着几次打开都没见到(只在当前版本没被确认过时累加) */
  streak: number
  /** 见到过这个锚点的原插件版本 */
  confirmed: string[]
}

/** 「没对上」要跨打开次数记账,存哪由宿主定(原型里给一个 Map 也行)。 */
export interface AnchorHistory {
  get(key: string): AnchorHistoryRecord | undefined
  set(key: string, rec: AnchorHistoryRecord): void
}

export interface ViewAnchorsOptions {
  onError?: (e: AnchorError) => void
  /** 每处理完一轮报一次,台架拿它量「重画 → 放回」的延迟 */
  onPass?: (info: { at: number; placed: number }) => void
  history?: AnchorHistory
  /** 原插件当前版本:见到过的版本不再判「没对上」(scope 自己给了 version 的以 scope 为准) */
  version?: string
  /** 连着几次打开都没见到才算「没对上」,缺省 3 */
  missLimit?: number
  /** 一个任务里同一挂件最多被重新挂几次,超过即停,缺省 200(真打转是无限次,早晚撞上;
   *  正常插件靠一串已 resolve 的 promise 在一个任务里连画几十次也是有的,别压太低) */
  loopLimit?: number
  /** 「下一个任务」的调度(重置硬闸计数用),缺省 MessageChannel(隐藏窗口里不被节流) */
  nextTask?: (fn: () => void) => void
  /** 仅供单测做负对照:noRemount = 只挂第一次;noIgnoreOwn = 不丢自家写入的记录(产品代码不传) */
  faults?: { noRemount?: boolean; noIgnoreOwn?: boolean }
}

export interface AnchorScope {
  readonly owner: string
  /** 把 el 放进 selector 匹配到的第一块里(start / end)或旁边(before / after)。返回撤销函数。 */
  insert(selector: string, el: Element, opts: { id: string; position?: AnchorPosition; sortKey?: number; target?: Element }): () => void
  /** 听 selector 那一块里的事件(根上委托,重画后不用重挂)。返回撤销函数。 */
  on(selector: string, event: string, fn: (e: Event, match: Element) => void, opts?: { id?: string }): () => void
  /** 只看 selector 那一块在不在(不放东西、不听事件),「见没见到」和同 id 的 insert 记在同一笔账上。返回撤销函数。 */
  watch(selector: string, opts: { id: string }): () => void
  /** 读 selector 那一块显示的字(不含拓展加的东西)。没有这一块 → null。 */
  text(selector: string, onMatch?: (target: Element) => void): string | null
  /** 撤掉这个拓展在这个视图里的全部挂件 */
  dispose(): void
}

export interface ViewAnchors {
  /** `version`:这个拓展叠着的原插件此刻的版本(「没对上」按版本记;缺省用整个引擎的 version) */
  scope(owner: string, opts?: { order?: number; version?: string }): AnchorScope
  hit(owner: string, id: string, point?: boolean): Element | null
  hooks(): AnchorHookStatus[]
  stats(): AnchorStats
  /** 视图关了:全部摘掉,并把这一次打开里各锚点见没见到记进 history(`countOpen: false` = 这次不算一次打开,
   *  比如挂载失败、原插件什么都没画出来;不碰 history)。之后不再接受登记。 */
  close(opts?: { countOpen?: boolean }): void
}

/** 宿主包在拓展节点外面的容器带这个属性,值 = `<拓展 id>/<挂件 id>` */
export const ANCHOR_ATTR = 'data-forsion-addon'

const POSITIONS: readonly AnchorPosition[] = ['start', 'end', 'before', 'after']
const BLOCKED = new Set<PropertyKey>(['stopPropagation', 'stopImmediatePropagation', 'preventDefault'])

interface Hook {
  key: string
  owner: string
  id: string
  kind: 'insert' | 'on' | 'watch'
  selector: string
  target?: Element
  rank: number
  scopeSeq: number
  seq: number
  /** 同一拓展、同一位置上几个挂件的先后(缺省 = seq;宿主传登记先后,撤下再挂回去也排回原位) */
  sortKey: number
  position: AnchorPosition
  wrapper: HTMLElement | null
  event: string
  fn: ((e: Event, match: Element) => void) | null
  stopped: AnchorErrorKind | null
  matches: number
  placements: number
  missRun: number
  maxMissRun: number
  historyKey: string
  version: string
}

const defaultNextTask = (fn: () => void): void => {
  if (typeof MessageChannel === 'function') {
    const ch = new MessageChannel()
    ch.port1.onmessage = () => { ch.port1.close(); fn() }
    ch.port2.postMessage(0)
  } else setTimeout(fn, 0)
}

export function createViewAnchors(root: Element, options: ViewAnchorsOptions = {}): ViewAnchors {
  const doc = root.ownerDocument
  const missLimit = options.missLimit ?? 3
  const loopLimit = options.loopLimit ?? 200
  const nextTask = options.nextTask ?? defaultNextTask
  const version = options.version ?? ''
  const faults = options.faults ?? {}
  const history: AnchorHistory = options.history ?? (() => { const m = new Map<string, AnchorHistoryRecord>(); return { get: (k) => m.get(k), set: (k, v) => { m.set(k, v) } } })()
  const hooks = new Map<string, Hook>()
  const listeners = new Map<string, (e: Event) => void>()
  const stats: AnchorStats = { callbacks: 0, passes: 0, writes: 0, dropped: 0, ignored: 0 }
  let scopeSeq = 0
  let hookSeq = 0
  let observing = false
  let closed = false
  let resetScheduled = false
  /** 这一次打开里见到过的锚点(按 history 的键记:同一挂件撤了再登记也算见过) */
  const seenKeys = new Set<string>()
  /** 硬闸计数按(拓展, 挂件 id)记,不挂在挂件对象上:拓展每次重画都重新登记同一个 id 也逃不掉 */
  const bursts = new Map<string, number>()
  /** 这一次打开里因为打转被停的(拓展, 挂件 id):再登记直接是停着的 */
  const loopStopped = new Set<string>()
  /** 处理一轮的过程中不回调 onError(回调里可能 close / 撤销,会和这一轮打架),处理完再报 */
  let passDepth = 0
  const queuedReports: AnchorError[] = []

  const emit = (e: AnchorError): void => {
    try { options.onError?.(e) } catch { /* 报错的回调自己炸了不能连累处理 */ }
  }
  const report = (h: Hook, kind: AnchorErrorKind, error: unknown): void => {
    const e = { owner: h.owner, id: h.id, kind, error, ...(h.target && { point: true }) }
    if (passDepth) queuedReports.push(e); else emit(e)
  }

  /** 拓展的容器本身,或在容器里面 */
  const isAddonNode = (n: Node | null): boolean => {
    for (let x: Element | null = n instanceof Element ? n : n?.parentElement ?? null; x && x !== root; x = x.parentElement) {
      if (x.hasAttribute(ANCHOR_ATTR)) return true
    }
    return false
  }

  /** 视图根里匹配 selector 的原插件节点(文档顺序;选择器写错会抛) */
  const findAll = (selector: string): Element[] => {
    const out: Element[] = []
    for (const el of Array.from(root.querySelectorAll(selector))) if (!isAddonNode(el)) out.push(el)
    return out
  }

  // A named mount shares placement, ordering and redraw handling with selector hooks.
  // Only a new registration can bind the name to a different element.
  const targets = (h: Hook): Element[] => h.target
    ? root.contains(h.target) && !isAddonNode(h.target) ? [h.target] : []
    : findAll(h.selector)

  /** 原插件把带记号的容器复制了一份(innerHTML += …、cloneNode、outerHTML 拼接):副本不是宿主管的,摘掉 */
  const sweepStrays = (): void => {
    const live = new Set<Element>()
    for (const h of hooks.values()) if (h.wrapper) live.add(h.wrapper)
    for (const el of Array.from(root.querySelectorAll(`[${ANCHOR_ATTR}]`))) {
      if (live.has(el) || !root.contains(el)) continue
      let inLive = false
      for (let x = el.parentElement; x && x !== root; x = x.parentElement) if (live.has(x)) { inLive = true; break }
      if (inLive) continue
      el.remove()
      stats.writes++
    }
  }

  const ordered = (): Hook[] => [...hooks.values()].sort((a, b) => a.rank - b.rank || a.scopeSeq - b.scopeSeq || a.sortKey - b.sortKey || a.seq - b.seq)

  /** 这一组容器在 target 的这个位置上是不是正好按顺序排着 */
  const inPlace = (target: Element, pos: AnchorPosition, list: Hook[]): boolean => {
    const ws = list.map((h) => h.wrapper!)
    if (pos === 'end' || pos === 'before') {
      let n: Node | null = pos === 'end' ? target.lastChild : target.previousSibling
      for (let i = ws.length - 1; i >= 0; i--) { if (n !== ws[i]) return false; n = n.previousSibling }
      return true
    }
    let n: Node | null = pos === 'start' ? target.firstChild : target.nextSibling
    for (const w of ws) { if (n !== w) return false; n = n.nextSibling }
    return true
  }

  /** 先把这一组摘下来再按顺序一次放回:参照节点在摘完之后才取,不会落在自己身上 */
  const place = (target: Element, pos: AnchorPosition, list: Hook[]): void => {
    const ws = list.map((h) => h.wrapper!)
    for (const w of ws) w.remove()
    const parent = pos === 'start' || pos === 'end' ? target : target.parentNode
    if (!parent) return
    const ref = pos === 'end' ? null : pos === 'start' ? target.firstChild : pos === 'before' ? target : target.nextSibling
    const frag = doc.createDocumentFragment()
    frag.append(...ws)
    parent.insertBefore(frag, ref)
  }

  const scheduleBurstReset = (): void => {
    if (resetScheduled) return
    resetScheduled = true
    nextTask(() => { resetScheduled = false; bursts.clear() })
  }

  /** 摘掉容器;只有它在视图里的那次才算一次写入(从已经被原插件丢掉的旧节点上拿下来,视图看不见) */
  const unmount = (h: Hook): void => {
    const w = h.wrapper
    if (!w?.parentNode) return
    const visible = root.contains(w)
    w.remove()
    if (visible) stats.writes++
  }

  const stop = (h: Hook, kind: AnchorErrorKind, error: unknown): void => {
    h.stopped = kind
    unmount(h)
    report(h, kind, error)
  }

  /** 硬闸。原插件整块重画时视图里每个挂件都会被一起重新挂,单看次数分不出是谁招的;
   *  只停超限里最后登记的那一个(新装的拓展最可能是起因),其余清零重来 —— 还在打转就下一轮再停下一个。 */
  const breakLoop = (): void => {
    let culprit: Hook | null = null
    for (const h of hooks.values()) if (!h.stopped && (bursts.get(h.key) ?? 0) > loopLimit && (!culprit || h.seq > culprit.seq)) culprit = h
    if (!culprit) return
    bursts.clear()
    loopStopped.add(culprit.key)
    stop(culprit, 'loop', new Error(`Re-attached more than ${loopLimit} times in one task; the plugin keeps redrawing when this node appears`))
  }

  const dropOwnRecords = (): void => {
    if (!faults.noIgnoreOwn) stats.dropped += observer.takeRecords().length
  }

  function reconcile(): void {
    passDepth++
    try { reconcilePass() } finally {
      passDepth--
      if (!passDepth) for (const e of queuedReports.splice(0)) emit(e)
    }
  }

  function reconcilePass(): void {
    stats.passes++
    let placed = 0
    const groups = new Map<Element, Map<AnchorPosition, Hook[]>>()
    for (const h of ordered()) {
      if (h.stopped) continue
      let found: Element[]
      try { found = targets(h) } catch (e) { stop(h, 'selector', e); continue }
      h.matches = found.length
      const target = found[0] ?? null
      if (target) { if (!h.target) seenKeys.add(h.historyKey); h.missRun = 0 } else { h.missRun++; if (h.missRun > h.maxMissRun) h.maxMissRun = h.missRun }
      if (h.kind !== 'insert') continue
      if (!target) { unmount(h); continue }
      if (faults.noRemount && h.placements > 0) continue
      let byPos = groups.get(target)
      if (!byPos) groups.set(target, byPos = new Map())
      const list = byPos.get(h.position)
      if (list) list.push(h); else byPos.set(h.position, [h])
    }
    for (const [target, byPos] of groups) {
      for (const [pos, list] of byPos) {
        if (inPlace(target, pos, list)) continue
        place(target, pos, list)
        for (const h of list) {
          h.placements++
          stats.writes++
          placed++
          bursts.set(h.key, (bursts.get(h.key) ?? 0) + 1)
        }
        scheduleBurstReset()
      }
    }
    breakLoop()
    sweepStrays()
    dropOwnRecords()
    options.onPass?.({ at: typeof performance !== 'undefined' ? performance.now() : Date.now(), placed })
  }

  const observer = new MutationObserver((records) => {
    stats.callbacks++
    if (!faults.noIgnoreOwn && records.every((r) => isAddonNode(r.target))) { stats.ignored++; return }
    reconcile()
  })

  const syncObserver = (): void => {
    if (hooks.size && !observing) {
      // 属性也看:原插件只换类名 / data-* 把一块显示出来时没有 childList 变化
      observer.observe(root, { childList: true, subtree: true, attributes: true })
      observing = true
    } else if (!hooks.size && observing) {
      observer.takeRecords()
      observer.disconnect()
      observing = false
    }
  }

  const dispatch = (type: string, e: Event): void => {
    const t = e.target as Node | null
    const start = t instanceof Element ? t : t?.parentElement ?? null
    if (!start || !root.contains(start) || isAddonNode(start)) return
    for (const h of ordered()) {
      // 前一个回调可能刚把它撤掉(快照里还在):已撤的不再调
      if (h.kind !== 'on' || h.event !== type || h.stopped || !h.fn || hooks.get(h.key) !== h) continue
      // 指到多处只认第一处(和 insert / text 同一条):点在第二处上不算
      let match: Element | null
      try { const first = findAll(h.selector)[0]; match = first && first.contains(start) ? first : null } catch (err) { stop(h, 'selector', err); continue }
      if (!match) continue
      const guarded = new Proxy(e, {
        get(target, prop) {
          if (BLOCKED.has(prop)) return () => report(h, 'blocked', new Error(`${String(prop)} is ignored: add-ons only listen`))
          const v = Reflect.get(target, prop, target)
          return typeof v === 'function' ? v.bind(target) : v
        },
      })
      try {
        const r = h.fn(guarded, match) as unknown
        if (r && typeof (r as PromiseLike<unknown>).then === 'function') (r as PromiseLike<unknown>).then(undefined, (err) => report(h, 'callback', err))
      } catch (err) { report(h, 'callback', err) }
    }
  }

  const syncListeners = (): void => {
    const wanted = new Set([...hooks.values()].filter((h) => h.kind === 'on').map((h) => h.event))
    for (const type of wanted) {
      if (listeners.has(type)) continue
      const fn = (e: Event): void => dispatch(type, e)
      root.addEventListener(type, fn, true)
      listeners.set(type, fn)
    }
    for (const [type, fn] of listeners) {
      if (wanted.has(type)) continue
      root.removeEventListener(type, fn, true)
      listeners.delete(type)
    }
  }

  const remove = (h: Hook): void => {
    if (hooks.get(h.key) !== h) return
    // 原插件刚重画、观察器还没来得及回调就撤销:先把待处理的记录拿出来,有原插件的变化就当场补一轮,
    // 不能和自家的摘除记录一起丢掉(否则留下来的挂件停在旧节点上)
    const pending = observing && !faults.noIgnoreOwn ? observer.takeRecords() : []
    hooks.delete(h.key)
    unmount(h)
    syncListeners()
    if (hooks.size && pending.some((r) => !isAddonNode(r.target))) reconcile()
    else { sweepStrays(); dropOwnRecords() }
    syncObserver()
  }

  const add = (h: Hook): () => void => {
    if (closed) throw new Error('View anchors are closed')
    const old = hooks.get(h.key)
    if (old) remove(old)
    if (loopStopped.has(h.key)) h.stopped = 'loop'
    hooks.set(h.key, h)
    syncListeners()
    syncObserver()
    reconcile()
    return () => remove(h)
  }

  const recordOf = (h: Hook): AnchorHistoryRecord => {
    const r = history.get(h.historyKey)
    return r ? { streak: r.streak, confirmed: [...r.confirmed] } : { streak: 0, confirmed: [] }
  }

  const expectedParent = (target: Element, pos: AnchorPosition): Node | null => (pos === 'start' || pos === 'end' ? target : target.parentNode)

  const hit = (h: Hook): Element | null => {
    if (h.stopped || h.kind === 'watch') return null
    let target: Element | undefined
    try { target = targets(h)[0] } catch { return null }
    if (!target) return null
    if (h.kind === 'insert' && (!h.wrapper || h.wrapper.parentNode !== expectedParent(target, h.position) || !root.contains(h.wrapper))) return null
    return target
  }

  return {
    hit(owner, id, point) {
      const h = hooks.get(point ? `point:${id}` : `${owner}\u0000${id}`)
      return h ? hit(h) : null
    },
    scope(owner, scopeOpts = {}) {
      if (!owner) throw new Error('scope needs an owner id')
      const seq = scopeSeq++
      const rank = scopeOpts.order ?? Number.MAX_SAFE_INTEGER
      const scopeVersion = scopeOpts.version ?? version
      const base = (id: string, selector: string, kind: 'insert' | 'on' | 'watch'): Hook => ({
        key: `${owner}\u0000${id}`, owner, id, kind, selector, rank, scopeSeq: seq, seq: hookSeq, sortKey: hookSeq++,
        position: 'end', wrapper: null, event: '', fn: null, stopped: null,
        matches: 0, placements: 0, missRun: 0, maxMissRun: 0,
        historyKey: `${owner}\u0000${id}\u0000${selector}`,
        version: scopeVersion,
      })
      return {
        owner,
        insert(selector, el, { id, position = 'end', sortKey, target }) {
          if (closed) throw new Error('View anchors are closed')
          if (!id) throw new Error('insert needs an id')
          if (!POSITIONS.includes(position)) throw new Error(`Unknown position: ${position}`)
          if (!el || el.nodeType !== 1) throw new Error('insert needs an element')
          if (el === root || el.contains(root)) throw new Error('Cannot insert the view root')
          const h = base(id, selector, 'insert')
          if (target) {
            h.target = target
            h.key = `point:${id}`
          }
          h.position = position
          if (typeof sortKey === 'number' && Number.isFinite(sortKey)) h.sortKey = sortKey
          const w = doc.createElement('span')
          w.setAttribute(ANCHOR_ATTR, `${owner}/${id}`)
          w.style.display = 'contents'
          w.append(el)
          h.wrapper = w
          return add(h)
        },
        on(selector, event, fn, onOpts = {}) {
          if (closed) throw new Error('View anchors are closed')
          if (typeof fn !== 'function') throw new Error('on needs a function')
          const h = base(onOpts.id ?? `on:${event}:${selector}`, selector, 'on')
          h.event = event
          h.fn = fn
          return add(h)
        },
        watch(selector, { id }) {
          if (closed) throw new Error('View anchors are closed')
          if (!id) throw new Error('watch needs an id')
          return add(base(id, selector, 'watch'))
        },
        text(selector, onMatch) {
          const el = findAll(selector)[0]
          if (!el) return null
          let s = ''
          const walk = (n: Node): void => {
            for (let c = n.firstChild; c; c = c.nextSibling) {
              if (c.nodeType === 3) s += (c as Text).data
              else if (c.nodeType === 1 && !(c as Element).hasAttribute(ANCHOR_ATTR) && c.nodeName !== 'STYLE' && c.nodeName !== 'SCRIPT') walk(c)
            }
          }
          walk(el)
          onMatch?.(el)
          return s
        },
        dispose() {
          for (const h of [...hooks.values()]) if (h.owner === owner) remove(h)
        },
      }
    },

    hooks() {
      return ordered().filter(h => !h.target).map((h): AnchorHookStatus => {
        let target: Element | null = null
        try { target = h.stopped ? null : findAll(h.selector)[0] ?? null } catch { /* 写错的选择器已在处理时停掉 */ }
        const mounted = h.kind === 'insert'
          ? !!target && !!h.wrapper && h.wrapper.parentNode === expectedParent(target, h.position) && root.contains(h.wrapper)
          : !!target
        const rec = recordOf(h)
        const state: AnchorState = h.stopped ? 'stopped'
          : mounted ? 'attached'
          : !target && !seenKeys.has(h.historyKey) && rec.streak >= missLimit && !rec.confirmed.includes(h.version) ? 'unmatched'
          : 'pending'
        return {
          owner: h.owner, id: h.id, kind: h.kind, selector: h.selector, state,
          matches: h.matches, placements: h.placements, missRun: h.missRun, maxMissRun: h.maxMissRun,
          ...(h.stopped ? { reason: h.stopped } : {}),
        }
      })
    },

    stats: () => ({ ...stats }),

    close(closeOpts = {}) {
      if (closed) return
      closed = true
      try {
        for (const h of closeOpts.countOpen === false ? [] : hooks.values()) {
          if (h.stopped || h.target) continue
          // 关之前看一眼此刻的 DOM:原插件刚画出来、观察器还没来得及回调的那一块也算见到
          if (!seenKeys.has(h.historyKey)) { try { if (findAll(h.selector).length) seenKeys.add(h.historyKey) } catch { /* 写错的选择器早停了 */ } }
          try {
            const rec = recordOf(h)
            if (seenKeys.has(h.historyKey)) {
              if (rec.streak !== 0 || !rec.confirmed.includes(h.version)) history.set(h.historyKey, { streak: 0, confirmed: rec.confirmed.includes(h.version) ? rec.confirmed : [...rec.confirmed, h.version] })
            } else if (!rec.confirmed.includes(h.version)) history.set(h.historyKey, { streak: rec.streak + 1, confirmed: rec.confirmed })
          } catch { /* 记账失败不能拦住摘除 */ }
        }
      } finally {
        for (const h of [...hooks.values()]) remove(h)
      }
    },
  }
}
