import type { BrowserWindow } from 'electron'

type StartupStage = 'processStart' | 'windowCreated' | 'firstFrame' | 'clickable' | 'engineReady' | 'inputReady'
type StartupSample = { stage: StartupStage; ms: number | null }

/** 引擎和主窗并行启动。按信号到达的顺序记，所有时间都用主进程的单调时钟。 */
export function createStartupTiming(write: (samples: StartupSample[]) => Promise<void>, now = () => process.uptime() * 1000) {
  const samples = new Map<StartupStage, number>([['processStart', 0]])
  let done = false
  let timeout: ReturnType<typeof setTimeout> | undefined

  function finish(): void {
    if (done) return
    done = true
    clearTimeout(timeout)
    setImmediate(async () => {
      const result: StartupSample[] = Array.from(samples, ([stage, ms]) => ({ stage, ms }))
      // 外部引擎或没有输入框的启动页可能始终缺一项，不能拿超时时间当就绪时间。
      for (const stage of ['engineReady', 'inputReady'] as const) {
        if (!samples.has(stage)) result.push({ stage, ms: null })
      }
      try { await write(result) } catch { /* 本机计时失败不影响应用 */ }
    })
  }

  function mark(stage: Exclude<StartupStage, 'processStart'>): void {
    if (done || samples.has(stage)) return
    if (stage === 'clickable' && !samples.has('firstFrame')) return
    if (stage === 'inputReady' && !samples.has('clickable')) return
    samples.set(stage, Math.round(now()))
    if (samples.size === 6) finish()
    else if (stage === 'clickable') timeout = setTimeout(finish, 60_000).unref()
  }

  // 工作区、原生首帧和窗口显示没有固定先后。首帧回调执行完后才能判断窗口是否仍然隐藏。
  function panelReady(win: BrowserWindow, current: () => boolean): void {
    if (done || samples.has('inputReady')) return
    const observe = () => {
      if (done || !current() || win.isDestroyed() || win.webContents.isDestroyed()) return
      if (!win.isVisible()) { win.once('show', observe); return }
      try { win.webContents.send('window:observeStartup') } catch { /* 窗口可能已退出 */ }
    }
    if (samples.has('firstFrame')) observe()
    else win.once('ready-to-show', () => setImmediate(observe))
  }

  return { mark, panelReady }
}
