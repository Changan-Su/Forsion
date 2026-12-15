/**
 * 应用 / 窗口引用 · Windows 真机探针:对着这台机器真跑 electron/appRefsWin.ts(本机 macOS 跑不了那两段 PowerShell)。
 *
 * 做法:esbuild 现打包 appRefsWin.ts → 用和 main.ts 同款的 execFile 选项起真的 PowerShell →
 *   ① 已安装应用的三路来源各扫到多少(AppsFolder / 开始菜单 .lnk / App Paths),AppsFolder 给不给快捷方式目标;
 *   ② 起记事本(标题带一次性口令)和一扇自己的 WinForms 窗口 → 列得出来、形状对、标识合法且不是 ApplicationFrameHost;
 *   ③ 状态五种里的四种(live / running / closed / missing)+ macOS 来的标识;
 *   ④ 点击:提窗口后**另起一个 PowerShell 读 GetForegroundWindow** 核对(不信后端自己报的);最小化后再提要还原;
 *      窗口改了标题仍认得(这次运行里记过的那一扇);应用引用在窗口开着时只切不多开;
 *   ⑤ 关掉 → closed / idle;按标识启动 → 窗口出现;关掉自己的窗口 → closed。
 * 只打印字段名、数量和自己建的那两扇窗口的标题,不打印机器上别的窗口 / 应用的名字。
 *
 * 用法(仅 Windows):node scripts/app-refs-windows.probe.cjs
 * --compile-only checks the native helper and resident worker lifecycle. It opens no windows.
 * --hotkey-guards-only runs the C# foreground handoff with deterministic Win32 and clock substitutes.
 * --modifier-focus-only runs the handoff checks with only disposable WinForms windows.
 * Add --cold-control to compare the same WinForms checks without the resident worker.
 * Add --require-attached on a desktop whose foreground policy denies the direct route.
 * --modifier-electron sends a fixture hotkey event over an isolated named pipe to the built app, with real foreground observation.
 * 由 .github/workflows/probe-app-refs-windows.yml 调用。结果:outputs/app-refs-windows/results.json。
 * 测不到的(要人在真桌面上点):见该 workflow 头注释里列的那几项。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const net = require('node:net')
const { execFile, execFileSync, spawn } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, 'outputs', 'app-refs-windows')
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const TOKEN = crypto.randomBytes(4).toString('hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : `  | ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
  return !!ok
}
async function until(fn, timeout = 30_000, interval = 500) {
  const end = Date.now() + timeout
  for (;;) {
    const v = await fn()
    if (v || Date.now() > end) return v
    await sleep(interval)
  }
}

function loadBackend() {
  const { buildSync } = require('esbuild')
  const src = buildSync({
    stdin: { contents: 'export * from "./appRefsWin"; export * from "./appRefsWinHotkey"', resolveDir: path.join(ROOT, 'electron') },
    bundle: true, write: false, logLevel: 'silent', platform: 'node', format: 'cjs',
  }).outputFiles[0].text
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', src)(mod, mod.exports, require)
  return mod.exports
}

function checkHotkeyGuards(nativeTypes) {
  const foreground = nativeTypes.match(/  static bool IsFront\([\s\S]*?(?=  static bool WaitFront\()/)[0]
  const handoff = nativeTypes.match(/  static uint HotkeySourceThread\([\s\S]*?(?=  public static string Focus\()/)[0]
  const methods = (foreground + handoff)
    .replaceAll('DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()', 'clock')
    .replaceAll('Thread.Sleep(', 'Sleep(')
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'app-refs-windows-hotkey-guards.cs'), 'utf8')
    .replace('  // PRODUCTION_HANDOFF_METHODS', methods)
  const expected = {
    attached: 'True|attached|1|1|1|80',
    'newer-foreground': 'False|direct|1|0|0|-1',
    'deadline-boundary': 'False|direct|1|1|1|-1',
    'store-expiry': 'False|direct|1|1|1|-1',
    'revealed-owner-changed': 'False|invalid-target|0|0|0|-1',
  }
  const script = [
    "$ErrorActionPreference = 'Stop'", "Add-Type -TypeDefinition @'", fixture, "'@",
    ...Object.keys(expected).map((name) => `[HotkeyGuards]::Run('${name}')`),
  ].join('\n').replace(/\r?\n/g, '\r\n')
  const output = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
  const actual = new Map(output.trim().split(/\r?\n/).map(line => {
    const [name, ...fields] = line.split('|')
    return [name, fields.join('|')]
  }))
  for (const [name, value] of Object.entries(expected)) {
    const receipt = actual.get(name)
    check(`mocked Win32 hotkey guard: ${name}`, receipt === value, { expected: value, actual: receipt })
  }
}

// ── 和 main.ts 里那个 run 同款的选项(windowsHide、环境变量并进去、不经 shell);多记一份耗时和失败时的 stderr ──
const timings = []
const run = (file, args, opts) => new Promise((resolve, reject) => {
  let op = '?'
  try { op = JSON.parse(Buffer.from(opts.env.FSN_APPREFS_IN, 'base64').toString('utf8')).op } catch { /* 不是后端的调用 */ }
  const t0 = Date.now()
  execFile(file, args, { timeout: opts?.timeoutMs ?? 8_000, maxBuffer: 4 << 20, windowsHide: true, ...(opts?.env ? { env: { ...process.env, ...opts.env } } : {}) }, (err, stdout, stderr) => {
    timings.push({ op, ms: Date.now() - t0, ok: !err })
    if (err) {
      console.log(`  [powershell ${op} failed after ${Date.now() - t0}ms] ${String(err.message).split('\n')[0].slice(0, 200)}`)
      const tail = String(stderr || '').trim().split(/\r?\n/).slice(0, 12).join('\n    ')
      if (tail) console.log(`    ${tail}`)
      reject(err)
    } else resolve(String(stdout))
  }).stdin?.end()
})

// ── 独立于后端的观测 / 摆布:前台窗口是谁、某个句柄还在不在 / 是不是最小化;最小化它、改它的标题 ──
const NATIVE_TYPE = String.raw`
using System;
using System.Runtime.InteropServices;
public static class FsnProbe {
  [StructLayout(LayoutKind.Sequential)] public struct Pt { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool SetWindowTextW(IntPtr h, string s);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref Pt p);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Pt p);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Pt p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint command);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
  public static bool ClickOwnedForeground(IntPtr h, uint expectedPid) {
    uint pid; Rect r; Pt old;
    if (GetForegroundWindow() != h || GetWindowThreadProcessId(h, out pid) == 0 || pid != expectedPid ||
        !GetClientRect(h, out r) || !GetCursorPos(out old)) return false;
    Pt p = new Pt { x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2 };
    if (!ClientToScreen(h, ref p) || GetAncestor(WindowFromPoint(p), 2) != h || !SetCursorPos(p.x, p.y)) return false;
    try {
      if (GetForegroundWindow() != h || GetAncestor(WindowFromPoint(p), 2) != h) return false;
      mouse_event(0x0006, 0, 0, 0, UIntPtr.Zero); // Left button down and up, inside the disposable fixture.
      return true;
    } finally {
      Pt now;
      if (GetCursorPos(out now) && now.x == p.x && now.y == p.y) SetCursorPos(old.x, old.y);
    }
  }
}
`
const NATIVE = `
Add-Type -IgnoreWarnings -TypeDefinition @'
${NATIVE_TYPE}
'@
$h = [IntPtr][long]$env:FSN_PROBE_HWND
if ($env:FSN_PROBE_CMD -eq 'min') { [void][FsnProbe]::ShowWindow($h, 6) }
if ($env:FSN_PROBE_CMD -eq 'title') { [void][FsnProbe]::SetWindowTextW($h, $env:FSN_PROBE_TEXT) }
$clicked = $env:FSN_PROBE_CMD -eq 'own-click' -and [FsnProbe]::ClickOwnedForeground($h, [uint32]$env:FSN_PROBE_TEXT)
[Console]::Out.Write((@{ fg = [FsnProbe]::GetForegroundWindow().ToInt64(); iconic = [FsnProbe]::IsIconic($h); alive = [FsnProbe]::IsWindow($h); visible = [FsnProbe]::IsWindowVisible($h); clicked = $clicked } | ConvertTo-Json -Compress))
`
function native(hwnd, cmd = '', text = '') {
  const out = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', NATIVE.replace(/\r?\n/g, '\r\n')],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000, env: { ...process.env, FSN_PROBE_HWND: String(hwnd || 0), FSN_PROBE_CMD: cmd, FSN_PROBE_TEXT: text } })
  return JSON.parse(out.trim())
}

/** Compile before the short activation lease starts, then observe without launching another compiler. */
function buildForegroundObserver(directory) {
  const exe = path.join(directory, 'ForegroundObserver.exe')
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -OutputType ConsoleApplication -OutputAssembly $env:FSN_FIXTURE -IgnoreWarnings -TypeDefinition @'
${NATIVE_TYPE}
public static class ForegroundObserver {
  public static void Main(string[] args) {
    IntPtr target = new IntPtr(long.Parse(args[0]));
    Console.Write(FsnProbe.GetForegroundWindow().ToInt64());
    Console.Write(" ");
    Console.Write(FsnProbe.IsWindowVisible(target) ? "visible" : "hidden");
  }
}
'@
`
  execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script.replace(/\r?\n/g, '\r\n')],
    { windowsHide: true, timeout: 30_000, env: { ...process.env, FSN_FIXTURE: exe } })
  return (hwnd) => {
    const out = execFileSync(exe, [String(hwnd)], { encoding: 'utf8', windowsHide: true, timeout: 3_000 })
    const [foreground, visibility] = out.trim().split(' ')
    return { fg: Number(foreground), visible: visibility === 'visible' }
  }
}
/** 标题里带口令的进程(系统自己报的 pid / 主窗口句柄,不经后端)。口令是本脚本生成的十六进制串。 */
function processByTitle(needle) {
  const out = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command',
    `ConvertTo-Json -Compress -InputObject @(Get-Process | Where-Object { $_.MainWindowTitle -like '*${needle}*' } | ForEach-Object { @{ pid = $_.Id; hwnd = $_.MainWindowHandle.ToInt64() } })`],
    { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  return JSON.parse(out.trim() || '[]')
}
const kill = (pid) => { try { process.kill(pid) } catch { /* 已经没了 */ } }

async function withOwnedWindows(test) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fsn-appref-hotkey-'))
  const exe = path.join(tmp, 'ForsionQAReference.exe')
  const children = []
  try {
    execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System,System.Drawing,System.Windows.Forms -OutputType WindowsApplication -OutputAssembly $env:FSN_FIXTURE -TypeDefinition @'
using System;
using System.Windows.Forms;
public static class Fixture {
  [STAThread] public static void Main(string[] args) {
    using (var window = new Form { Text = args[0], Width = 480, Height = 300 })
      Application.Run(window);
  }
}
'@
`.replace(/\r?\n/g, '\r\n')], {
      env: { ...process.env, FSN_FIXTURE: exe }, windowsHide: true, timeout: 30_000,
    })
    const start = async (role) => {
      const title = `fsn-appref-${role}-${TOKEN}`
      const child = spawn(exe, [title], { stdio: 'ignore' })
      children.push(child)
      const window = await until(() => processByTitle(title).find((entry) => entry.pid === child.pid), 10_000, 300)
      if (!window) throw new Error(`Missing owned fixture window: ${role}`)
      return window
    }
    await test(start, tmp)
  } finally {
    await Promise.all(children.map((child) => new Promise((resolve) => {
      if (!child.pid || child.exitCode !== null) { resolve(); return }
      child.once('close', resolve)
      child.kill()
    })))
    if (path.dirname(path.resolve(tmp)) === path.resolve(os.tmpdir())) {
      try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) }
      catch (error) {
        // A system input method can still hold its own log after Electron has exited.
        if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error
        console.warn(`Fixture cleanup deferred: Windows still holds a file (${error.code}).`)
      }
    }
  }
}

function startResidentWorker(createWinHotkeyActivation, ownPid) {
  const receipt = { ready: false, responses: [], child: null, exit: null }
  const controller = createWinHotkeyActivation({
    ownPid,
    spawn: (file, args, opts) => {
      const child = spawn(file, args, opts)
      receipt.child = child
      let output = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        output += chunk
        for (let newline; (newline = output.indexOf('\n')) >= 0;) {
          const line = output.slice(0, newline).replace(/\r$/, '')
          output = output.slice(newline + 1)
          if (line === 'ready') receipt.ready = true
          else receipt.responses.push({ step: line.split('\t')[1], focused: line.startsWith('1\t') })
        }
      })
      child.once('close', (code, signal) => { receipt.exit = { code, signal } })
      return child
    },
  })
  controller.setEnabled(true)
  return {
    controller, receipt,
    ready: () => until(() => receipt.ready, 11_000, 40),
    close: () => {
      controller.setEnabled(false)
      return until(() => receipt.exit, 4_000, 40)
    },
  }
}

async function stopsWithParent() {
  const fixture = spawn(process.execPath, [__filename, '--hotkey-worker-parent-fixture'], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  let workerPid
  fixture.on('message', (msg) => { if (msg.parent === fixture.pid) workerPid = msg.worker })
  fixture.on('error', () => {})
  try {
    if (!await until(() => Number.isSafeInteger(workerPid) && workerPid > 0, 15_000, 50)) return false
  } finally {
    fixture.kill()
  }
  return !!await until(() => {
    try { process.kill(workerPid, 0); return false }
    catch (error) { return error.code === 'ESRCH' }
  }, 4000, 50)
}

async function checkOwnedHandoff(focusWinWindowFromHotkey, createWinHotkeyActivation, unframe) {
  const coldControl = process.argv.includes('--cold-control')
  if (coldControl) console.log('Running the original cold compilation path with the same 1500 ms deadline.')
  await withOwnedWindows(async (start) => {
    const target = await start('target')
    const resident = coldControl ? null : startResidentWorker(createWinHotkeyActivation, target.pid)
    try {
      if (resident && !check('the resident foreground worker is ready', await resident.ready())) return
      const earlier = await start('earlier')
      const current = await start('current')
      const source = await until(() => {
        const { fg } = native(0)
        return [earlier, current].find((w) => w.hwnd === fg)
      }, 5_000, 300)
      if (!source) throw new Error('No source fixture received foreground; no activation attempted.')
      const requireAttached = process.argv.includes('--require-attached')
      if (requireAttached && !native(source.hwnd, 'own-click', String(source.pid)).clicked) {
        throw new Error('The fixture did not own the clickable foreground; no activation attempted.')
      }
      const stale = source === earlier ? current : earlier
      let result
      const deps = {
        ownPid: target.pid,
        run: async (...args) => { const stdout = await run(...args); result = unframe(stdout); return stdout },
      }
      const invoke = async (from) => {
        const original = { windowId: from.hwnd, pid: source.pid }
        // Make the synthetic event just older than either runtime's millisecond clock read.
        const firedAt = Date.now() - 5
        if (!resident) return focusWinWindowFromHotkey(deps, target.hwnd, original, firedAt)
        const focused = await resident.controller.focus(target.hwnd, original, firedAt)
        result = resident.receipt.responses.at(-1)
        return focused
      }
      const denied = await invoke(stale)
      const stillSource = native(0).fg === source.hwnd
      if (!check('modifier handoff denies a stale HWND despite the matching foreground PID',
        !denied && result?.step === 'source-changed' && stillSource,
        { handled: denied, step: result?.step, sourceStillForeground: stillSource, resident: !coldControl })) return
      result = null
      const accepted = await invoke(source)
      const isTarget = !!(await until(() => native(0).fg === target.hwnd, 3_000, 300))
      check('modifier handoff brings only the verified target forward',
        (result?.step === 'direct' || result?.step === 'attached') && isTarget,
        { nativeReportedFocused: accepted, step: result?.step, targetForeground: isTarget, resident: !coldControl })
      if (requireAttached) check('the foreground policy exercised the attached fallback', result?.step === 'attached')
    } finally { if (resident) await resident.close() }
  })
}

async function checkElectronHandoff() {
  const { boot, launch } = require('./lib/uiux-electron.cjs')
  await withOwnedWindows(async (start, tmp) => {
    const helper = path.join(ROOT, 'node_modules/@forsion/tangu-computer-use/prebuilt/windows/windows-bridge.exe')
    // Separate both the app profile and the live named pipe. The installed copy can have its own subscriber.
    const hash = (value, n) => crypto.createHash('sha256').update(value).digest('hex').slice(0, n)
    const domain = `forsion-qa-appref-${TOKEN}`
    const user = hash(`${domain}\\${os.userInfo().username}`, 8)
    const pipe = `\\\\.\\pipe\\tangu-computer-use-recorder-${user}-${hash(fs.readFileSync(helper), 12)}`
    Object.assign(process.env, {
      USERDOMAIN: domain, USERPROFILE: tmp, LOCALAPPDATA: path.join(tmp, 'local-data'),
      PI_COMPUTER_USE_WINDOWS_HELPER_PATH: helper, TANGU_HARNESS_QUIET: '0',
    })
    let subscribed
    const clients = new Set()
    const server = net.createServer((socket) => {
      clients.add(socket)
      socket.on('close', () => clients.delete(socket))
      socket.on('error', () => {})
      socket.setEncoding('utf8')
      let buffer = ''
      socket.on('data', (part) => {
        buffer += part
        for (let nl; (nl = buffer.indexOf('\n')) >= 0;) {
          const req = JSON.parse(buffer.slice(0, nl))
          buffer = buffer.slice(nl + 1)
          if (req.cmd === 'hotkeySubscribe' && req.gesture === 'modPair') {
            socket.write(JSON.stringify({ id: req.id, ok: true, result: { subscribed: true } }) + '\n')
            subscribed = { req, socket }
          }
        }
      })
    })
    let ctx
    try {
      const observe = buildForegroundObserver(tmp)
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipe, resolve) })
      ctx = await launch({ tag: 'appref-foreground', overrideHome: true })
      const { app, win } = ctx
      await boot(app, win, { space: 'tangu', width: 900, height: 620 })
      await app.evaluate(({ BrowserWindow }) => {
        const child = process.mainModule.require('node:child_process')
        const sync = process.mainModule.require('node:module').syncBuiltinESMExports
        const telemetry = globalThis.__probeHotkeyTelemetry = { handles: [], workers: [] }
        const nativeHandle = BrowserWindow.prototype.getNativeWindowHandle
        Object.defineProperty(BrowserWindow.prototype, 'getNativeWindowHandle', {
          configurable: true, writable: true,
          value: function (...args) {
            const handle = Reflect.apply(nativeHandle, this, args)
            telemetry.handles.push({ at: Date.now(), hwnd: handle.length === 8 ? Number(handle.readBigUInt64LE()) : handle.readUInt32LE() })
            return handle
          },
        })
        const spawn = child.spawn
        child.spawn = function (file, args, options) {
          const worker = spawn.apply(this, arguments)
          if (options?.env?.FSN_APPREF_HOTKEY_OWNER !== String(process.pid)) return worker
          const started = Date.now()
          const receipt = { pid: worker.pid, started, ready: false, readyMs: null, writes: [], responses: [], exit: null }
          telemetry.workers.push(receipt)
          globalThis.__probeHotkeyWorker = receipt
          const write = worker.stdin.write
          worker.stdin.write = function (line, ...rest) {
            const [target, origin, originPid, deadline] = String(line).trim().split('\t').map(Number)
            receipt.writes.push({ at: Date.now(), target, origin, originPid, deadline })
            return Reflect.apply(write, this, [line, ...rest])
          }
          let output = ''
          worker.stdout.setEncoding('utf8')
          worker.stdout.on('data', (chunk) => {
            output += chunk
            for (let newline; (newline = output.indexOf('\n')) >= 0;) {
              const line = output.slice(0, newline).replace(/\r$/, '')
              output = output.slice(newline + 1)
              if (line === 'ready') {
                receipt.ready = true
                receipt.readyMs = Date.now() - started
              }
              else receipt.responses.push({ step: line.split('\t')[1], focused: line.startsWith('1\t'), at: Date.now() })
            }
          })
          worker.once('close', (code, signal) => { receipt.exit = { code, signal, ms: Date.now() - started } })
          return worker
        }
        sync()
      })
      const desktop = await app.evaluate(({ BrowserWindow }, url) => {
        const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL() === url)
        if (!window) throw new Error('No owned Forsion window')
        const handle = window.getNativeWindowHandle()
        return { hwnd: handle.length === 8 ? Number(handle.readBigUInt64LE()) : handle.readUInt32LE(), pid: process.pid }
      }, win.url())
      await win.evaluate(() => {
        window.__probeRefs = []
        window.tangu.appRefs.onHotkey((ref) => window.__probeRefs.push(ref))
        window.tangu.appRefs.setGlobalHotkey('')
      })
      if (!await until(() => !subscribed || subscribed.socket.destroyed, 3000, 50)) {
        throw new Error('The previous helper subscription did not turn off')
      }
      subscribed = undefined
      await win.evaluate(() => window.tangu.appRefs.setGlobalHotkey('mod+mod'))
      const connection = await until(() => !subscribed?.socket.destroyed &&
        subscribed?.req.excludePids?.includes(desktop.pid) && subscribed, 15_000, 100)
      if (!connection) throw new Error('Isolated desktop did not subscribe to the fixture hotkey pipe')
      if (!await until(() => app.evaluate(() => globalThis.__probeHotkeyWorker?.ready), 15_000, 100)) {
        const observed = await app.evaluate(() => globalThis.__probeHotkeyWorker)
        throw new Error('No ready resident worker observed: ' + JSON.stringify(observed ?? null))
      }
      await app.evaluate(({ BrowserWindow }, url) => {
        BrowserWindow.getAllWindows().find((window) => window.webContents.getURL() === url)?.hide()
      }, win.url())
      const candidates = [await start('electron-first'), await start('electron-second')]
      const source = await until(() => {
        const { fg } = observe(0)
        return candidates.find(candidate => candidate.hwnd === fg)
      }, 6_000, 150)
      if (!source) throw new Error('Neither owned source fixture received foreground; no hotkey event sent')
      const earlier = candidates.find(candidate => candidate !== source)
      const sent = []
      const send = (source, title, t, role) => {
        sent.push({ at: t, sentAt: Date.now(), hwnd: source.hwnd, pid: source.pid, role })
        connection.socket.write(JSON.stringify({
          ev: { t, kind: 'hotkey', gesture: 'modPair', front: {
            pid: source.pid, windowId: source.hwnd, app: 'Forsion QA Reference',
            exe: 'ForsionQAReference.exe', path: path.join(tmp, 'ForsionQAReference.exe'),
            title,
          } },
        }) + '\n')
      }
      const ref = (role) => `fsn-appref-electron-${role}-${TOKEN}`
      send(earlier, ref('earlier'), await app.evaluate(() => Date.now()), 'stale')
      const oldRef = await until(async () => {
        const refs = await win.evaluate(() => window.__probeRefs)
        return refs.length === 1 && refs[0]?.name === ref('earlier')
      }, 2500, 70)
      await sleep(1600)
      if (!check('a stale source keeps the original ref but leaves the newer foreground in place',
        !!oldRef && observe(0).fg === source.hwnd)) return

      async function checkRejectedTime(role, offset) {
        await win.evaluate(() => { window.__probeRefs = [] })
        const before = await app.evaluate(() => globalThis.__probeHotkeyWorker?.writes.length)
        send(source, ref(role), Date.now() + offset, role)
        const delivered = await until(async () => {
          const refs = await win.evaluate(() => window.__probeRefs)
          return refs.length === 1 && refs[0]?.name === ref(role)
        }, 2500, 40)
        const after = await app.evaluate(() => globalThis.__probeHotkeyWorker?.writes.length)
        const current = observe(desktop.hwnd)
        return check(role + ' event preserves its sole reference and never sends a worker request',
          !!delivered && before === after && current.fg === source.hwnd && !current.visible,
          { delivered: !!delivered, before, after })
      }
      const expired = await checkRejectedTime('expired', -1600)
      const future = await checkRejectedTime('far-future', 120)
      if (!expired || !future) return

      await win.evaluate(() => { window.__probeRefs = [] })
      const eventTime = await app.evaluate(() => Date.now()) + 15
      send(source, ref('source'), eventTime, 'near-future')
      const focused = !!(await until(() => observe(desktop.hwnd).fg === desktop.hwnd, 4_000, 150))
      const refs = await win.evaluate(() => window.__probeRefs)
      const application = observe(desktop.hwnd)
      const worker = await app.evaluate(() => globalThis.__probeHotkeyWorker)
      const handles = await app.evaluate(() => globalThis.__probeHotkeyTelemetry.handles)
      const receive = handles.findLast(handle => handle.hwnd === desktop.hwnd && Math.abs(handle.at - eventTime) <= 50)
      const observedLead = receive ? eventTime - receive.at : null
      check('a helper timestamp leading Electron still delivers one reference and activates the real HWND',
        focused && worker?.ready && worker.responses.length === 2 && refs.length === 1 &&
          worker.responses[0].step === 'source-changed' && !worker.responses[0].focused &&
          ['direct', 'attached'].includes(worker.responses[1].step) &&
          observedLead > 0 && observedLead <= 16 &&
          worker.writes.length === 2 && worker.writes[1].deadline >= receive.at + 1500 &&
          worker.writes[1].deadline < eventTime + 1500 && worker.writes[1].deadline <= worker.writes[1].at + 1500 &&
          refs[0]?.kind === 'window' && refs[0]?.name === ref('source'),
        { references: refs.length, targetForeground: focused, targetVisible: application.visible,
          endingForeground: application.fg === desktop.hwnd ? 'target' : application.fg === source.hwnd ? 'source' : 'other',
          observedLead, eventTime, receive, worker })
      await win.evaluate(() => window.tangu.appRefs.setGlobalHotkey(''))
      check('disabling the modifier pair stops its resident foreground worker',
        !!await until(() => app.evaluate(() => globalThis.__probeHotkeyWorker?.exit), 4000, 50))
      const telemetry = await app.evaluate(() => globalThis.__probeHotkeyTelemetry)
      fs.writeFileSync(path.join(OUT, 'modifier-electron-telemetry.json'),
        JSON.stringify({ desktop, sent, telemetry }, null, 2))
    } finally {
      if (ctx) await ctx.close()
      for (const socket of clients) socket.destroy()
      if (server.listening) await new Promise((resolve) => server.close(resolve))
    }
  })
}

async function main() {
  if (process.platform !== 'win32') { console.error('This probe requires Windows'); process.exit(2) }
  fs.mkdirSync(OUT, { recursive: true })
  const backend = loadBackend()
  const { NATIVE_WINDOW_TYPES, PS_NATIVE, PS_SHELL, parseWinFocus, parseWinInstalled, parseWinSnapshot, resolveWinView, buildWinIndex, canonWinId,
    createWinAppRefs, focusWinWindowFromHotkey, createWinHotkeyActivation, unframe } = backend
  if (process.argv.includes('--hotkey-worker-parent-fixture') && process.send) {
    const resident = startResidentWorker(createWinHotkeyActivation, process.pid)
    if (await resident.ready()) process.send({ parent: process.pid, worker: resident.receipt.child.pid })
    else { await resident.close(); process.exitCode = 1 }
    return
  }
  const refs = createWinAppRefs({ ownPid: process.pid, run, fileIcon: async (p) => (fs.existsSync(p) ? 'data:probe' : null) })
  const ps = (script, req, timeoutMs) => run(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script.replace(/\r?\n/g, '\r\n')],
    { env: { FSN_APPREFS_IN: Buffer.from(JSON.stringify(req), 'utf8').toString('base64') }, timeoutMs })
  if (process.argv.includes('--hotkey-guards-only') || process.argv.includes('--compile-only') ||
      !(process.argv.includes('--modifier-electron') || process.argv.includes('--modifier-focus-only'))) {
    checkHotkeyGuards(NATIVE_WINDOW_TYPES)
    if (results.some((result) => !result.ok)) process.exitCode = 1
    if (process.argv.includes('--hotkey-guards-only')) return
  }
  if (process.argv.includes('--compile-only')) {
    const result = parseWinFocus(await ps(PS_NATIVE, { op: 'hotkey-focus', hwnd: 0, origin: 0 }, 20_000))
    if (!check('PowerShell compiles the Windows helper and rejects null window handles', result?.focused === false, result)) process.exitCode = 1
    const resident = startResidentWorker(createWinHotkeyActivation, process.pid)
    try {
      if (!check('the native foreground worker compiles and becomes ready', await resident.ready())) process.exitCode = 1
      else {
        // The headless Node runner owns no windows, and these handles are outside the Win32 HWND range.
        for (let i = 0; i < 2; i++) {
          await resident.controller.focus(0x1ffff_ffff, { windowId: 0x1ffff_fffe, pid: 4 }, Date.now() - 5)
        }
        if (!check('the same resident worker declines two invalid HWNDs within their original leases',
          resident.receipt.responses.length === 2 && resident.receipt.responses.every(reply => !reply.focused && reply.step === 'invalid-target'),
          resident.receipt.responses)) process.exitCode = 1
        resident.receipt.child.stdin.write('malformed\n')
        if (!check('a malformed request closes the private worker', (await until(() => resident.receipt.exit, 4000, 40))?.code === 0)) {
          process.exitCode = 1
        }
      }
    } finally { await resident.close() }
    const used = startResidentWorker(createWinHotkeyActivation, process.pid)
    try {
      const ready = await used.ready()
      if (!check('disabling the worker closes its child process', ready && !!await used.close())) process.exitCode = 1
    } finally {
      await used.close()
    }
    if (!check('the resident worker exits when only its fixture parent is stopped', await stopsWithParent())) process.exitCode = 1
    const missingRoot = path.join(os.tmpdir(), `fsn-missing-system-root-${TOKEN}`)
    if (fs.existsSync(missingRoot)) throw new Error('Unexpected path at the nonexistent SystemRoot test location')
    let attempts = 0
    const missing = createWinHotkeyActivation({
      ownPid: process.pid, env: { ...process.env, SystemRoot: missingRoot },
      spawn: (...args) => {
        if (++attempts > 2) throw new Error('Unexpected extra startup attempt')
        return spawn(...args)
      },
    })
    try {
      missing.setEnabled(true)
      const activated = await missing.focus(0x1ffff_ffff, { windowId: 0x1ffff_fffe, pid: 4 }, Date.now() - 5)
      if (!check('an asynchronous Windows launch failure settles without restarting', !activated && attempts === 1, { attempts })) {
        process.exitCode = 1
      }
    } finally { missing.setEnabled(false) }
    if (!check('a separate native observer compiles and reports the null HWND as absent', native(0).alive === false)) process.exitCode = 1
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fsn-appref-observer-'))
    try {
      const compiled = buildForegroundObserver(tmp)(0)
      if (!check('the precompiled observer reports a numeric foreground and a hidden null HWND',
        Number.isSafeInteger(compiled.fg) && compiled.fg >= 0 && compiled.visible === false)) process.exitCode = 1
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
    return
  }
  const electronHandoff = process.argv.includes('--modifier-electron')
  if (electronHandoff || process.argv.includes('--modifier-focus-only')) {
    if (electronHandoff) await checkElectronHandoff()
    else await checkOwnedHandoff(focusWinWindowFromHotkey, createWinHotkeyActivation, unframe)
    const file = electronHandoff ? 'modifier-electron.json' : 'modifier-focus.json'
    fs.writeFileSync(path.join(OUT, file), JSON.stringify({ results, timings }, null, 2))
    if (results.some((entry) => !entry.ok)) process.exitCode = 1
    return
  }
  const rawView = async () => resolveWinView(parseWinSnapshot(await ps(PS_NATIVE, { op: 'snapshot', own: process.pid }, 20_000)))
  const spawned = []
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fsn-appref-'))

  console.log(`os ${os.release()} | node ${process.version} | script chars: native ${PS_NATIVE.length}, shell ${PS_SHELL.length}`)
  try {
    const n = execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString() + " | appx packages: " + @(Get-AppxPackage -ErrorAction SilentlyContinue).Count'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).trim()
    console.log(`powershell ${n}`)
  } catch (e) { console.log(`powershell info unavailable: ${String(e.message).split('\n')[0]}`) }

  try {
    // 这个探针会起、也会杀记事本:机器上已经开着记事本就不跑(新版记事本是一个进程管所有窗口,杀了会连带关掉别人的)
    const isNotepad = (id) => id === 'notepad.exe' || id.startsWith('microsoft.windowsnotepad_')
    if ((await rawView()).windows.some((w) => isNotepad(w.id))) { console.error('Close Notepad first: this probe starts and kills Notepad.'); process.exit(2) }

    // ── ① 已安装应用:三路来源 ──
    const installedRaw = parseWinInstalled(await ps(PS_SHELL, { op: 'installed' }, 60_000).catch(() => null))
    if (check('installed scan returns a readable frame', !!installedRaw)) {
      const withTarget = installedRaw.start.filter((s) => /\.exe$/i.test(s.target)).length
      const packaged = installedRaw.start.filter((s) => backend.isPackagedAumid(s.aumid)).length
      console.log(`  sources: start=${installedRaw.start.length} (exe target=${withTarget}, packaged=${packaged}), links=${installedRaw.links.length}, appPaths=${installedRaw.paths.length}, errors=${JSON.stringify(installedRaw.errors)}`)
      check('AppsFolder lists Start-menu apps', installedRaw.start.length > 0, installedRaw.start.length)
      check('AppsFolder items expose System.Link.TargetParsingPath for classic apps', withTarget > 0, withTarget)
      check('Start-menu .lnk scan resolves targets', installedRaw.links.some((l) => /\.exe$/i.test(l.target)), installedRaw.links.length)
      check('App Paths registry is readable', installedRaw.paths.length > 0, installedRaw.paths.length)
      check('no source reported an error', installedRaw.errors.length === 0, installedRaw.errors)
      const index = buildWinIndex(installedRaw)
      const listed = [...index.values()].filter((a) => a.listed)
      console.log(`  index: ${index.size} ids (${listed.length} listed; launch kinds: ${JSON.stringify(listed.reduce((m, a) => ({ ...m, [a.launch.kind]: (m[a.launch.kind] || 0) + 1 }), {}))}; with icon path: ${listed.filter((a) => a.icon).length})`)
      check('index has launchable apps', listed.length > 0, listed.length)
    }

    // ── ② 起两扇自己的窗口 ──
    const fileA = path.join(tmp, `fsn-appref-a-${TOKEN}.txt`)
    fs.writeFileSync(fileA, '')
    const tokenA = `fsn-appref-a-${TOKEN}`
    const titleB = `fsn-appref-b-${TOKEN}`
    spawn('notepad.exe', [fileA], { detached: true, stdio: 'ignore' }).unref()
    const formB = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command',
      'Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.Text = $env:FSN_PROBE_TITLE; $f.Width = 480; $f.Height = 320; $f.ShowInTaskbar = $true; [System.Windows.Forms.Application]::Run($f)'],
    // 不带 windowsHide:那个开关是让进程的**第一次 ShowWindow 按隐藏处理**,窗体会跟着控制台一起看不见(第一次真跑就栽在这:列不出这扇窗口)
    { stdio: 'ignore', env: { ...process.env, FSN_PROBE_TITLE: titleB } })
    spawned.push(formB.pid)

    let list = null
    const both = await until(async () => {
      list = await refs.list()
      return list.windows.some((w) => w.title.includes(tokenA)) && list.windows.some((w) => w.title === titleB)
    }, 60_000, 1_000)
    console.log(`  list: windows=${list.windows.length}, apps=${list.apps.length} (running=${list.apps.filter((a) => a.running).length}), error=${list.error ?? 'none'}`)
    console.log(`  window fields: ${Object.keys(list.windows[0] || {}).join(',')} | app fields: ${Object.keys(list.apps[0] || {}).join(',')}`)
    check('list has no error', !list.error, list.error)
    check('both probe windows are listed', both, { notepad: list.windows.some((w) => w.title.includes(tokenA)), form: list.windows.some((w) => w.title === titleB) })
    check('window shape {id, app, title} with canonical ids', list.windows.length > 0 && list.windows.every((w) => typeof w.app === 'string' && typeof w.title === 'string' && w.title && canonWinId(w.id) === w.id))
    check('app shape {id, name, running} with canonical ids', list.apps.length > 0 && list.apps.every((a) => typeof a.name === 'string' && a.name && typeof a.running === 'boolean' && canonWinId(a.id) === a.id))
    check('nothing is attributed to ApplicationFrameHost', ![...list.windows, ...list.apps].some((x) => /applicationframehost/i.test(x.id)))
    check('running apps come first', list.apps.findIndex((a) => !a.running) === -1 || list.apps.slice(list.apps.findIndex((a) => !a.running)).every((a) => !a.running))
    const kinds = list.windows.reduce((m, w) => { const k = w.id.includes('%21') ? 'aumid' : 'exe'; return { ...m, [k]: (m[k] || 0) + 1 } }, {})
    console.log(`  window id kinds: ${JSON.stringify(kinds)}`)
    if (!both) throw new Error('probe windows did not appear; cannot continue')

    const winA = list.windows.find((w) => w.title.includes(tokenA))
    const winB = list.windows.find((w) => w.title === titleB)
    console.log(`  A: id=${winA.id} app=${winA.app} title=${winA.title}`)
    console.log(`  B: id=${winB.id} app=${winB.app} title=${winB.title}`)
    check('own WinForms window is owned by powershell.exe', winB.id === 'powershell.exe', winB.id)
    check('Notepad id is an exe name or a packaged AUMID', winA.id === 'notepad.exe' || /^microsoft\.windowsnotepad_[a-z0-9]{13}%21/.test(winA.id), winA.id)
    check('window owner apps are listed as running under the same id', [winA, winB].every((w) => list.apps.some((a) => a.id === w.id && a.running)))

    const sysA = processByTitle(tokenA)[0]
    const sysB = processByTitle(titleB)[0]
    check('system reports a main window for both', !!sysA && !!sysB, { a: !!sysA, b: !!sysB })
    spawned.push(sysA?.pid)
    const view = await rawView()
    const rawA = view.windows.find((w) => w.title.includes(tokenA))
    const rawB = view.windows.find((w) => w.title === titleB)
    check('hwnd / pid match what the system reports', rawA?.hwnd === sysA?.hwnd && rawA?.pid === sysA?.pid && rawB?.hwnd === sysB?.hwnd && rawB?.pid === sysB?.pid,
      { a: [rawA?.hwnd === sysA?.hwnd, rawA?.pid === sysA?.pid], b: [rawB?.hwnd === sysB?.hwnd, rawB?.pid === sysB?.pid] })
    check('own process windows are excluded', !view.windows.some((w) => w.pid === process.pid))
    console.log(`  raw view: windows=${view.windows.length} (off-desktop=${view.windows.filter((w) => !w.onScreen).length}, minimized=${view.windows.filter((w) => w.min).length}, untitled=${view.windows.filter((w) => !w.title).length}), running ids=${view.running.size}`)

    const refA = { kind: 'window', id: winA.id, name: winA.title }
    const refB = { kind: 'window', id: winB.id, name: winB.title }
    const appA = { kind: 'app', id: winA.id, name: winA.app }

    // ── ③ 状态 ──
    const states = async (list_) => (await refs.status(list_)).map((s) => s.state)
    // 状态类的检查都留重试余量:某一次 PowerShell 超时后,后端 15 秒内不再重起(那段时间窗口一律报 closed),不该算成红
    const settles = async (list_, want) => {
      let got = null
      const ok = await until(async () => { got = await states(list_); return JSON.stringify(got) === JSON.stringify(want) }, 25_000, 1_500)
      return { ok: !!ok, got }
    }
    const st = await settles([refA, refB, appA, { kind: 'window', id: winA.id, name: `no-such-window-${TOKEN}` },
      { kind: 'app', id: `fsn-not-installed-${TOKEN}.exe`, name: 'x' }, { kind: 'app', id: 'com.apple.finder', name: 'Finder' }], ['live', 'live', 'running', 'closed', 'missing', 'missing'])
    check('status: live / live / running / closed / missing / missing', st.ok, st.got)
    const icons = await refs.icons([winA.id, winB.id, `fsn-not-installed-${TOKEN}.exe`])
    check('icons: both ids resolve to an existing exe path; unknown id is null', icons[winA.id] === 'data:probe' && icons[winB.id] === 'data:probe' && icons[`fsn-not-installed-${TOKEN}.exe`] === null, icons)

    // ── ④ 点击 ──
    const front = await refs.frontmost()
    check('frontmost returns a reference shape', !!front && (front.kind === 'window' || front.kind === 'app') && canonWinId(front.id) === front.id, front && { kind: front.kind, ours: front.name.includes(TOKEN) })

    const openAndObserve = async (label, ref, sys, landed) => {
      const r = await refs.open(ref)
      const seen = await until(() => { const n = native(sys.hwnd); return n.fg === sys.hwnd && !n.iconic ? n : null }, 5_000, 300)
      return check(`open ${label}: backend says landed=${landed} and the system foreground window is it`, r.ok && r.landed === landed && !!seen, { result: r, foreground: !!seen })
    }
    await openAndObserve('window B', refB, sysB, 'window')
    await openAndObserve('window A', refA, sysA, 'window')
    await openAndObserve('window B again (from behind A)', refB, sysB, 'window')

    check('minimize A (system call) took effect', native(sysA.hwnd, 'min').alive && (await until(() => native(sysA.hwnd).iconic, 5_000, 300)))
    await sleep(1_200) // 让后端那份 1 秒内复用的快照过期
    check('status: minimized window is still live', (await settles([refA], ['live'])).ok)
    await openAndObserve('minimized window A (restores it)', refA, sysA, 'window')

    // 标题变了:B 是 list() 时记过的那一扇 —— 标题全变(对不上任何相近规则)仍认得、仍提得上来
    const renamed = `fsn-renamed-${TOKEN}`
    native(sysB.hwnd, 'title', renamed)
    check('title change took effect', await until(async () => (await rawView()).windows.some((w) => w.hwnd === sysB.hwnd && w.title === renamed), 10_000, 500))
    await sleep(1_200)
    check('status: remembered window is live after its title changed', (await settles([refB], ['live'])).ok)
    await openAndObserve('window A (to move away from B)', refA, sysA, 'window')
    await openAndObserve('window B by its old title', refB, sysB, 'window')

    // 应用引用:窗口开着 → 只切过去,不多开
    const countA = async () => (await rawView()).windows.filter((w) => w.id === winA.id).length
    const before = await countA()
    await openAndObserve('app A while its window is open (switches, does not launch)', appA, sysA, 'app')
    await sleep(1_500)
    check('no extra window was opened', (await countA()) === before, { before, after: await countA() })

    // ── ⑤ 关掉 → 状态翻转;按标识启动 ──
    kill(sysA.pid)
    check('A is gone (system)', await until(() => !native(sysA.hwnd).alive, 15_000, 500))
    const closed = await until(async () => { const s = await states([refA, appA]); return s[0] === 'closed' && s[1] === 'idle' ? s : null }, 20_000, 1_500)
    check('status after closing: window closed, app idle (still known on this machine)', !!closed, closed || await states([refA, appA]))

    const launched = await refs.open(appA)
    check('open app A when not running: launched', launched.ok && launched.landed === 'app', launched)
    const back = await until(async () => (await rawView()).windows.find((w) => w.id === winA.id), 30_000, 1_000)
    check('a window of app A appeared after launch', !!back)
    if (back) spawned.push(back.pid)
    await sleep(1_200)
    check('status after launch: app running', (await settles([appA], ['running'])).ok)
    check('window reference to the closed window falls back to the app', await (async () => { const r = await refs.open(refA); return r.ok && (r.landed === 'app' || r.landed === 'window') })())

    const bad = await refs.open({ kind: 'app', id: `fsn-not-installed-${TOKEN}.exe`, name: 'x' })
    check('open unknown id: not_installed', !bad.ok && bad.error === 'not_installed', bad)

    kill(formB.pid)
    check('B is gone (system)', await until(() => !native(sysB.hwnd).alive, 15_000, 500))
    const closedB = await until(async () => ((await states([refB]))[0] === 'closed'), 20_000, 1_500)
    check('status after closing B: closed', closedB)
  } catch (e) {
    check('probe ran to the end', false, String(e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e))
  } finally {
    try { for (const w of (await rawView()).windows.filter((x) => x.title.includes(TOKEN))) kill(w.pid) } catch { /* 尽力 */ }
    for (const pid of spawned) if (pid) kill(pid)
    fs.rmSync(tmp, { recursive: true, force: true })
    const byOp = {}
    for (const t of timings) (byOp[t.op] ||= []).push(t.ms)
    const summary = Object.fromEntries(Object.entries(byOp).map(([op, ms]) => { ms.sort((a, b) => a - b); return [op, { n: ms.length, median: ms[ms.length >> 1], max: ms[ms.length - 1] }] }))
    console.log(`  powershell timings (ms): ${JSON.stringify(summary)} | failed calls: ${timings.filter((t) => !t.ok).length}`)
    fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ os: os.release(), results, timings: summary }, null, 2))
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`${results.length - failed.length} passed, ${failed.length} failed`)
  process.exitCode = failed.length ? 1 : 0
}
const HOSTED_REF = 'codex/windows-appref-hotkey-clock-proof'
const hostedElectron = process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REF_NAME === HOSTED_REF &&
  !process.argv.includes('--modifier-electron')

function runHostedElectron() {
  if (process.platform !== 'win32' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
      process.env.GITHUB_WORKFLOW !== 'probe-app-refs-windows' || process.env.GITHUB_JOB !== 'app-refs') {
    throw new Error('The hosted Electron foreground probe needs the existing isolated Windows job')
  }
  const repo = path.dirname(ROOT)
  const base = '892b1339fe11b529d83f970f64d1de1852cf8690'
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim()
  const head = git('rev-parse', 'HEAD')
  git('fetch', '--no-tags', '--depth=1', 'origin', base)
  if (head !== process.env.GITHUB_SHA || git('diff', '--name-only', base, head) !== 'desktop/scripts/app-refs-windows.probe.cjs') {
    throw new Error('Expected the exact main source with only this instrument changed')
  }
  fs.mkdirSync(OUT, { recursive: true })
  const npm = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const runNpm = (cwd, args) => execFileSync(process.execPath, [npm, ...args], { cwd, stdio: 'inherit', windowsHide: true, timeout: 420_000 })
  runNpm(path.join(repo, 'tangu-agent'), ['ci', '--no-audit', '--no-fund'])
  runNpm(ROOT, ['run', 'build'])
  const main = fs.readFileSync(path.join(ROOT, 'out/main/main.js'))
  if (!main.includes('FSN_APPREF_HOTKEY_PARENT') || main.includes('FSN_HOTKEY_ASSEMBLY')) {
    throw new Error('Expected the current resident worker in the exact Electron bundle')
  }
  const provenance = { base, head, productMerge: '6fd468b3d09cdc3073f13d8925b30a64101ecc17',
    electron: require('electron/package.json').version,
    mainSha256: crypto.createHash('sha256').update(main).digest('hex'),
    productBlobs: Object.fromEntries(['appRefsWin.ts', 'appRefsWinHotkey.ts', 'main.ts']
      .map((name) => [name, git('rev-parse', `HEAD:desktop/electron/${name}`)])) }
  fs.writeFileSync(path.join(OUT, 'hosted-electron-provenance.json'), JSON.stringify(provenance, null, 2))
  const attempts = []
  for (let number = 1; number <= 2; number++) {
    const proof = path.join(OUT, 'modifier-electron.json')
    const telemetry = path.join(OUT, 'modifier-electron-telemetry.json')
    if (fs.existsSync(proof)) fs.unlinkSync(proof)
    if (fs.existsSync(telemetry)) fs.unlinkSync(telemetry)
    const run = require('node:child_process').spawnSync(process.execPath, [__filename, '--modifier-electron'], {
      cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 150_000,
    })
    console.log(`Owned Electron attempt ${number}`)
    if (run.stdout) process.stdout.write(run.stdout)
    if (run.stderr) process.stderr.write(run.stderr)
    fs.writeFileSync(path.join(OUT, `electron-${number}.log`), (run.stdout ?? '') + (run.stderr ?? ''))
    const receipt = fs.existsSync(proof) ? JSON.parse(fs.readFileSync(proof, 'utf8')) : null
    const trace = fs.existsSync(telemetry) ? JSON.parse(fs.readFileSync(telemetry, 'utf8')) : null
    attempts.push({ number, status: run.status, signal: run.signal, error: run.error?.message, receipt, trace })
    fs.writeFileSync(path.join(OUT, 'hosted-electron-results.json'), JSON.stringify({ provenance, attempts }, null, 2))
  }
  if (attempts.some((attempt) => attempt.status !== 0 || !attempt.receipt)) process.exitCode = 1
}

Promise.resolve().then(hostedElectron ? runHostedElectron : main)
  .catch((e) => { console.error(e); process.exitCode = 1 })
