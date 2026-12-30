import type { BrowserWindow, IpcMainEvent } from 'electron'
import type { BackendManager } from './backendManager'

type StartupStage = 'processStart' | 'windowCreated' | 'firstFrame' | 'clickable' | 'engineReady' | 'inputReady'
type StartupSample = { stage: StartupStage; ms: number | null }

/** 引擎和主窗并行启动。按信号到达的顺序记，所有时间都用主进程的单调时钟。 */
export function createStartupTiming(write: (samples: StartupSample[]) => Promise<void>, now = () => process.uptime() * 1000) {
  const samples = new Map<StartupStage, number>([['processStart', 0]])
  let done = false
  let engineSettled = false
  let waitingForInput = false
  let inputBlocked = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  let stopWindow: (() => void) | undefined
  let stopEngine: (() => void) | undefined
  let sequence = 0

  function finish(): void {
    if (done) return
    done = true
    clearTimeout(timeout)
    stopWindow?.()
    setImmediate(async () => {
      const result: StartupSample[] = Array.from(samples, ([stage, ms]) => ({ stage, ms }))
      // 外部引擎或没有输入框的启动页可能始终缺一项，不能拿超时时间当就绪时间。
      for (const stage of ['engineReady', 'inputReady'] as const) {
        if (!samples.has(stage)) result.push({ stage, ms: null })
      }
      try { await write(result) } catch { /* 本机计时失败不影响应用 */ }
    })
  }

  // 一次健康检查就可能耗尽一分钟。只有引擎启动有了结果，才给没有输入框的页面限时。
  function checkCompletion(): void {
    if (!engineSettled || done) return
    if (samples.has('inputReady')) finish()
    else if (!waitingForInput || inputBlocked) {
      clearTimeout(timeout)
      timeout = undefined
    } else if (!timeout) timeout = setTimeout(finish, 60_000).unref()
  }

  function mark(stage: Exclude<StartupStage, 'processStart'>): void {
    if (done) return
    if (stage === 'clickable') {
      if (!samples.has('firstFrame')) return
      waitingForInput = true
    }
    if (stage === 'inputReady' && !waitingForInput) return
    if (!samples.has(stage)) samples.set(stage, Math.round(now()))
    if (stage === 'engineReady') {
      engineSettled = true
      stopEngine?.()
    }
    checkCompletion()
  }

  function noEngine(): void {
    if (engineSettled) return
    engineSettled = true
    stopEngine?.()
    checkCompletion()
  }

  function watchEngine(backend: Pick<BackendManager, 'onStatus'> | null): void {
    if (!backend) return noEngine()
    stopEngine = backend.onStatus(({ state }) => {
      if (state === 'ready') mark('engineReady')
      else if (state === 'crashed') noEngine()
    })
  }

  function watchWindow(win: BrowserWindow, current: () => BrowserWindow | null, trusted: (e: IpcMainEvent) => boolean): void {
    if (done) return
    stopWindow?.()
    mark('windowCreated')
    const wc = win.webContents
    const ipc = wc.ipc
    let painted = false
    let panel = false
    let request: number | undefined
    const live = () => win === current() && !win.isDestroyed() && !wc.isDestroyed()
    const visible = () => live() && win.isVisible() && !win.isMinimized()
    const fromMain = (e: IpcMainEvent) => live() && e.sender === wc && !!e.senderFrame && e.senderFrame === wc.mainFrame && trusted(e)
    function observe(): void {
      if (!painted || !panel || request !== undefined || samples.has('inputReady') || !visible()) return
      request = ++sequence
      try { wc.send('window:observeStartup', request) } catch { request = undefined }
    }
    function firstFrame(): void {
      if (!live()) return
      painted = true
      mark('firstFrame')
      observe()
    }
    function panelReady(e: IpcMainEvent): void {
      if (!fromMain(e)) return
      panel = true
      observe()
    }
    function receive(e: IpcMainEvent, stage: unknown, id: unknown): void {
      if (request === undefined || id !== request || !fromMain(e)) return
      if (!visible()) return pause()
      if (stage === 'clickable' || stage === 'inputReady') mark(stage)
      else if (waitingForInput && (stage === 'inputBlocked' || stage === 'inputPending')) {
        inputBlocked = stage === 'inputBlocked'
        checkCompletion()
      }
    }
    // 恢复显示或重载后要重新看当前页面。旧请求即使来自同一个 webContents 也不能补记。
    function pause(): void {
      if (request === undefined) return
      request = undefined
      waitingForInput = false
      inputBlocked = false
      checkCompletion()
      if (!samples.has('inputReady') && !wc.isDestroyed()) {
        try { wc.send('window:observeStartup', null) } catch { /* 页面可能已退出 */ }
      }
    }
    // 被导航守卫取消的跳转仍然使用原文档，等主框架提交导航再作废请求。
    function navigate(): void {
      panel = false
      pause()
    }
    function stop(): void {
      pause()
      win.off('ready-to-show', firstFrame)
      win.off('show', observe).off('restore', observe)
      win.off('hide', pause).off('minimize', pause)
      win.off('closed', stop)
      wc.off('did-navigate', navigate)
      ipc.off('window:mainPanelReady', panelReady)
      ipc.off('window:singleColumnReady', panelReady)
      ipc.off('window:startupStage', receive)
      stopWindow = undefined
    }
    stopWindow = stop
    win.once('ready-to-show', firstFrame)
    win.on('show', observe).on('restore', observe)
    win.on('hide', pause).on('minimize', pause)
    win.once('closed', stop)
    wc.on('did-navigate', navigate)
    ipc.on('window:mainPanelReady', panelReady)
    ipc.on('window:singleColumnReady', panelReady)
    ipc.on('window:startupStage', receive)
  }

  return { mark, watchWindow, watchEngine, noEngine }
}
