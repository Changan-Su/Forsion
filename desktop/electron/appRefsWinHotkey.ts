import { spawn, type ChildProcessByStdio, type SpawnOptionsWithStdioTuple } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { NATIVE_WINDOW_TYPES, WIN_HOTKEY_CLOCK_SKEW_MS, WIN_HOTKEY_LEASE_MS, winHotkeyRequest } from './appRefsWin'

// This worker has no commands other than a focus request on the parent's private stdin.
const POWERSHELL_WORKER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -IgnoreWarnings -WarningAction SilentlyContinue -TypeDefinition @'
${NATIVE_WINDOW_TYPES}
public static class FsnHotkeyWorker {
  const int MaxRequestChars = 96;

  static string ReadRequest() {
    var line = new StringBuilder(MaxRequestChars);
    for (;;) {
      int c = Console.Read();
      if (c < 0) return null;
      if (c == '\n') return line.ToString();
      if (line.Length == MaxRequestChars || c > 127) return null;
      line.Append((char)c);
    }
  }

  static void WatchParent(int parentPid) {
    try {
      using (Process parent = Process.GetProcessById(parentPid)) parent.WaitForExit();
    } catch (ArgumentException) {
      // The parent already exited.
    }
    Environment.Exit(0);
  }

  public static void Serve(int parentPid, int ownerPid) {
    var watch = new Thread(delegate() { WatchParent(parentPid); });
    watch.IsBackground = true;
    watch.Start();
    Console.WriteLine("ready");
    Console.Out.Flush();
    string line;
    while ((line = ReadRequest()) != null) {
      string[] values = line.Split('\t');
      long target, origin, deadline;
      int originPid;
      if (values.Length != 4 ||
          !long.TryParse(values[0], out target) || target <= 0 ||
          !long.TryParse(values[1], out origin) || origin <= 0 || origin == target ||
          !int.TryParse(values[2], out originPid) || originPid <= 0 || originPid == ownerPid ||
          !long.TryParse(values[3], out deadline) || deadline <= 0) return;

      long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
      long remaining = deadline - now;
      string step = "expired";
      bool focused = false;
      if (remaining > 0 && remaining <= ${WIN_HOTKEY_LEASE_MS + WIN_HOTKEY_CLOCK_SKEW_MS}) {
        focused = FsnAppRefs.FocusFromHotkey(target, ownerPid, origin, originPid, deadline, out step);
      }
      Console.WriteLine((focused ? "1" : "0") + "\t" + step);
      Console.Out.Flush();
    }
  }
}
'@
[FsnHotkeyWorker]::Serve([int]$env:FSN_APPREF_HOTKEY_PARENT, [int]$env:FSN_APPREF_HOTKEY_OWNER)
`.replace(/\r?\n/g, '\r\n')

type Child = ChildProcessByStdio<Writable, Readable, null>
type SpawnWorker = (file: string, args: string[], options: SpawnOptionsWithStdioTuple<'pipe', 'pipe', 'ignore'>) => Child
type Request = NonNullable<ReturnType<typeof winHotkeyRequest>>
type Pending = { request: Request; timer: NodeJS.Timeout; resolve: (focused: boolean) => void }
type Worker = { child: Child; startup: NodeJS.Timeout; ready: boolean; output: string; stopped: boolean; inFlight?: Pending }

const STARTUP_TIMEOUT_MS = 10_000
const REPLY = /^([01])\t(?:invalid-target|already-front|source-changed|direct|attached|expired)$/

export function createWinHotkeyActivation(deps: {
  ownPid: number
  now?: () => number
  env?: NodeJS.ProcessEnv
  spawn?: SpawnWorker
}) {
  const now = deps.now ?? Date.now
  const env = deps.env ?? process.env
  const powershell = `${env.SystemRoot || env.windir || 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  const spawnWorker: SpawnWorker = deps.spawn ?? ((file, args, options) => spawn(file, args, options))
  let enabled = false
  let restartAfterClose = false
  let current: Worker | null = null
  let waiting: Pending | undefined

  function settle(pending: Pending | undefined, focused: boolean): void {
    if (!pending) return
    clearTimeout(pending.timer)
    pending.resolve(focused)
  }

  function clearWaiting(): void {
    const pending = waiting
    waiting = undefined
    settle(pending, false)
  }

  function stop(worker: Worker): void {
    if (worker.stopped) return
    worker.stopped = true
    clearTimeout(worker.startup)
    settle(worker.inFlight, false)
    worker.inFlight = undefined
    worker.child.stdin.destroy()
    worker.child.kill()
  }

  function dispatch(worker: Worker): void {
    const pending = waiting
    if (worker.stopped || !worker.ready || !pending || worker.inFlight) return
    const { hwnd, origin, originPid, deadline } = pending.request
    if (now() >= deadline) { clearWaiting(); return }
    waiting = undefined
    worker.inFlight = pending
    worker.child.stdin.write(`${hwnd}\t${origin}\t${originPid}\t${deadline}\n`)
  }

  function readReply(worker: Worker, chunk: string): void {
    if (worker.stopped) return
    worker.output += chunk
    if (worker.output.length > 64) { stop(worker); return }
    const newline = worker.output.indexOf('\n')
    if (newline < 0) return
    if (newline !== worker.output.length - 1) { stop(worker); return }
    const line = worker.output.slice(0, newline).replace(/\r$/, '')
    worker.output = ''
    if (!worker.ready && line === 'ready') {
      worker.ready = true
      clearTimeout(worker.startup)
      dispatch(worker)
      return
    }
    const result = REPLY.exec(line)
    const pending = worker.inFlight
    if (!pending || !result) { stop(worker); return }
    worker.inFlight = undefined
    settle(pending, result[1] === '1' && now() < pending.request.deadline)
    dispatch(worker)
  }

  function start(): Worker | null {
    let child: Child
    try {
      child = spawnWorker(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', POWERSHELL_WORKER], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
        env: { ...env, FSN_APPREF_HOTKEY_PARENT: String(process.pid), FSN_APPREF_HOTKEY_OWNER: String(deps.ownPid) },
      })
    } catch { return null }
    const worker: Worker = {
      child, startup: setTimeout(() => stop(worker), STARTUP_TIMEOUT_MS), ready: false, output: '', stopped: false,
    }
    current = worker
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => readReply(worker, chunk))
    child.stdin.on('error', () => stop(worker))
    child.on('error', () => stop(worker))
    child.once('close', () => {
      worker.stopped = true
      clearTimeout(worker.startup)
      settle(worker.inFlight, false)
      worker.inFlight = undefined
      if (current !== worker) return
      current = null
      const shouldRestart = enabled && (restartAfterClose || (worker.ready && waiting !== undefined))
      restartAfterClose = false
      if (shouldRestart) {
        if (waiting && now() >= waiting.request.deadline) clearWaiting()
        if (!start()) clearWaiting()
      } else clearWaiting()
    })
    return worker
  }

  function setEnabled(value: boolean): void {
    if (enabled === value) return
    enabled = value
    restartAfterClose = false
    if (!value) {
      clearWaiting()
      if (current) stop(current)
      return
    }
    if (current) restartAfterClose = current.stopped
    else start()
  }

  function focus(hwnd: number, source: Record<string, unknown> | null, firedAt: number | null): Promise<boolean> {
    const requestedAt = now()
    const request = enabled && winHotkeyRequest(deps.ownPid, hwnd, source, firedAt, requestedAt)
    if (!request || request.firedAt < (current?.inFlight?.request.firedAt ?? 0) ||
        request.firedAt < (waiting?.request.firedAt ?? 0)) return Promise.resolve(false)
    clearWaiting()
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (waiting === pending) clearWaiting()
        // Never let a delayed reply on the old transport match a later event.
        else if (current?.inFlight === pending) stop(current)
      }, request.deadline - requestedAt)
      const pending = { request, resolve, timer }
      waiting = pending
      const worker = current ?? start()
      if (worker) dispatch(worker)
      else clearWaiting()
    })
  }

  return { setEnabled, focus }
}
