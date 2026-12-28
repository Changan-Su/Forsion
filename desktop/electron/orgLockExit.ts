/**
 * 组织的 Unit 开着时发现该锁(orgLock.ts):怎么停下来、换成锁定窗口。
 * 顺序:立刻不再接新活(终端、MCP、云端推送、引擎)→ 收起窗口 → 没存的字写进本机 → 正常退出链。
 * 保存只走页面和主进程,不靠引擎,所以引擎和保存同时进行。整段有时限:到点不管停在哪一步都结束进程。
 * 纯逻辑零 electron 依赖,vitest 直测。
 */
export interface OrgLockExitDeps {
  /** 现在的结论,只看本机的记录;有结论会顺带调到 lock()。 */
  look(): unknown
  /** 有没有窗口正给人看着。有 = 退出后打开锁定窗口;收着的直接退。 */
  visible(): boolean
  /** 不再接新活:依次同步调用,哪个出错都不拦着后面的。 */
  close: Array<() => unknown>
  stopEngine(): Promise<unknown>
  hide(): Promise<unknown>
  /** 没存的内容写进本机。 */
  save(): Promise<unknown>
  /** 走正常退出。 */
  quit(): void
  /** 进程真正退出前调一次。 */
  onExit(fn: () => void): void
  /** 打开锁定窗口(另起进程)。 */
  openLockWindow(): void
  /** 到点还没退:直接结束进程。 */
  kill(): void
  log(m: string): void
  /** 收窗、保存各自最多等多久;整段最多多久。 */
  stepMs?: number
  limitMs?: number
}

export function createOrgLockExit(d: OrgLockExitDeps) {
  const stepMs = d.stepMs ?? 3_000
  /** 启动时核对过、照常开着。false = 还没开起来(启动那道闸自己处理)。 */
  let live = false
  let leaving = false
  let show = false
  let opened = false
  const openOnce = (): void => { if (show && !opened) { opened = true; d.openLockWindow() } }
  const within = (what: string, run: () => Promise<unknown>): Promise<void> => new Promise((resolve) => {
    const t = setTimeout(() => { d.log(`[org-lock] ${what}: gave up waiting after ${stepMs}ms`); resolve() }, stepMs)
    const done = (e?: unknown): void => { if (e) d.log(`[org-lock] ${what} failed: ${(e as Error)?.message || e}`); clearTimeout(t); resolve() }
    try { run().then(() => done(), (e) => done(e ?? 'unknown')) } catch (e) { done(e) }
  })
  return {
    live: (): boolean => live,
    start(): void { live = true },
    leaving: (): boolean => leaving,
    lock(reason: string): void {
      if (!live || leaving) return
      live = false
      leaving = true
      d.log(`[org-lock] locking: ${reason}`)
      show ||= d.visible()
      d.onExit(openOnce)
      setTimeout(() => { d.log('[org-lock] still running at the time limit, ending the process'); openOnce(); d.kill() }, d.limitMs ?? 20_000)
      for (const stop of d.close) { try { stop() } catch (e) { d.log(`[org-lock] stop failed: ${(e as Error)?.message || e}`) } }
      void d.stopEngine().catch((e) => d.log(`[org-lock] engine: ${(e as Error)?.message || e}`))
      void within('hide', d.hide).then(() => within('save', d.save)).then(d.quit)
    },
    /** 有人要看这一份(再启动一次、点程序坞、从个人切过来):先看一眼结论。
     *  true = 锁了或正在锁,别亮正常窗口;锁定窗口会在退出后打开。 */
    blocked(): boolean {
      if (live) d.look()
      if (leaving) show = true
      return leaving
    },
  }
}
export type OrgLockExit = ReturnType<typeof createOrgLockExit>

export interface UnitSecondInstance {
  quitArg: string
  backgroundArg: string
  switchArg: string
  quit(): void
  blocked(): boolean
  forward(): void
  receive(): boolean
  showMain(): void
}
/** 文件夹 Unit 正开着时又被启动了一次。 */
export function unitSecondInstance(argv: string[], d: UnitSecondInstance): void {
  // 装更新前默认那台发来的退出请求:走正常退出(退出前确认照旧)
  if (argv.includes(d.quitArg)) { d.quit(); return }
  if (argv.includes(d.backgroundArg)) return // 个人那份要它在后台跑:已经在跑了
  if (d.blocked()) return
  d.forward()
  if (!d.receive() && !argv.includes(d.switchArg)) d.showMain() // 为切换来的:请求已经被取走,或者对方反悔了
}
