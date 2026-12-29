/**
 * 插件沙箱(方案 A,tangu-agent/docs/plugin-sandbox.md)的端到端契约(真 Electron 父进程 + 它真起的沙箱子进程)。
 *
 * 证的是:
 *   1 引擎发 client_cmd(plugin.start)→ 渲染层 claim(digest = body 的 sha256)→ 主进程真起一份 Forsion → result 回到引擎,
 *     带运行态状态(视图注册了、插件自己的 console 在)和一张 JPEG 截图
 *   2 隔离:沙箱的 userData / home / 工作区 / 智库都在 <forsionHome>/sandbox/<id> 下;用户这份的智库一个文件都没多
 *   3 保存即重载:改 main.js → 子进程监视到 → 新标记出现、loads 增加
 *   4 在沙箱里跑插件命令;命令里调 window.tangu.sandbox.action('report') → 父进程把话放进对话输入框
 *   5 setup 抛错 → 状态 failed,带原文
 *   6 对话卡:工具结果里嵌的状态画成沙箱卡,「打开沙箱窗口」可点
 *   7 安装到我的 Forsion(确认框在台架里自动点「安装」)→ plugins/<id> 出现,不带 node_modules;
 *     (11-28 方案 A)装完状态 same、卡片变「已安装」;再点不弹框不重装(code same);从沙箱窗口点的安装,确认框在沙箱进程那边
 *     (台架用 FORSION_HARNESS_SANDBOX_CONFIRM 替用户点,只认开发构建),用户那份主窗上不弹;改了插件 → older、按钮叫「更新」
 *   8 停止 → 子进程退出;再关父进程不留孤儿
 *   9 负对照:非插件文件夹 → invalid_args,不起进程
 *  11 (11-03)插件带的 Space 列得出来、启动就落在它上面;Ribbon 上没有内置 Space;沙箱 home 里没播种内置插件
 *  12 (11-03)在沙箱里动手:read 给出带引用的大纲 → type 填输入框 → click 按钮 → 回执里有插件新写的 console、
 *     弹出的提示和一张新截图(和上一张不同 = 不是旧帧);press Enter;files 备好路径后点 <input type=file> 直接拿到文件
 *  14 (11-15)read 报开关的 pressed / 只读框的 read-only;命令等自己弹的框 → 几秒内回 pending,在框里点完它跑完;
 *     目标被通知盖住 → 先关通知再点;右下角的按钮被「这是沙箱」说明条盖住 → 先收起说明条再点(11-23);settings 打开设置窗口(s 引用、插件自绘面板),window "settings" 在里面动手、截图、关掉
 *  15 (12-05)拓展:用户这份装着原插件(market-<uuid> 目录 + 它存的数据),起拓展的沙箱 → 原插件只拷包、保留目录名、不带数据,
 *     沙箱配置里开拓展开关,状态 addon 报原插件找到了 + 用户那份开关是关的;落在原插件的 Space;拓展插进原插件视图的按钮
 *     读得到、点得到;command 跑原插件的命令,拓展挂的 after 跟着跑;负对照 = 普通插件的沙箱里没有别的包、配置没写开关、addon = null
 *     (12-06)15h 拓展的右栏卡不报「N 个视图」、不给「安装到我的 Forsion」,说叠在原插件上 + 不是造物项目的说明 + 开关关着的提示;
 *     15i 负对照 = 换回普通插件,右栏卡照旧;15j 拓展的沙箱窗口顶条没有「安装」,换成「怎么加载」(普通插件的顶条有「安装」见 7e)
 *     (12-06 第 7 步)15k 原插件自己 requiresPlugins 点名的随包内置包也播种进沙箱;15l 用户那份的原插件换了版本 → 再 start 时
 *     沙箱重起、拷进去的是新版。两项各只改一样,各带一次「什么都没变 = 就地重载」的对照(按状态的 loads 认:新进程从 1 数)
 *  10 (`--focus`,仅 macOS,会真把窗口叫到前面几秒)「打开沙箱窗口」第一次、以及被别的窗口盖住之后再点一次,
 *     沙箱窗口都排在屏幕最前(读系统窗口列表的前后顺序)
 *
 * ⚠️ 量的是 out/ 里的产物,源码改了没 `npm run build` 就是白测。
 * 跑:node .claude/hooks/devlock.cjs run --vehicle=e2e --what="plugin sandbox" -- npm run check:pluginsandbox
 * `SHOT_DIR=<目录>` 额外落沙箱窗口截图(子进程自己截的那张)与对话卡截图;`-- --focus` 加跑第 10 项(会抢几秒前台)。
 * Windows 真前台验收(PowerShell):先设 `$env:STAGE_ELECTRON = 'C:\path\to\Electron.exe'`(独立副本),
 * 再跑 `npm run check:pluginsandbox -- --windows-foreground`。先点沙箱再点露出的主窗口,看到 READY 再点对话卡的「打开沙箱窗口」。
 * Windows `--keep-addon-running` 故意不换回普通插件，15g 必须检出仍存活的同一进程（退出码 3）。
 * computer use 走查:`STAGE_ELECTRON=<单独身份的 Electron 拷贝>/Contents/MacOS/Electron`(gui-verify §4.2)+ `SBX_HOLD=1`:
 * 右栏卡出来以后停住、打印 HOLD,等 `<临时 home>/kick` 出现(最多 30 分钟)再接着跑。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { execFileSync } = require('child_process')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')

const ROOT = path.join(__dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-plugsbx-'))
const UD = path.join(home, 'userdata')
const VAULT = path.join(home, 'vault')
const PLUGIN_ID = 'sbx-fixture'
const PLUGIN = path.join(home, 'projects', PLUGIN_ID)
const SBX = path.join(home, 'sandbox', PLUGIN_ID)
const ADDON_ID = 'sbx-base-badge'
const ADDON_SBX = path.join(home, 'sandbox', ADDON_ID)
const SHOT_DIR = process.env.SHOT_DIR ? path.resolve(process.env.SHOT_DIR) : null

const mainJs = (marker) => `console.log('${marker}')
console.log('SBX_SKIN ' + document.documentElement.dataset.skin)
ctx.registerView({ id: 'fixture-view', title: 'Sandbox fixture', mount(el) {
  const b = document.createElement('h1'); b.textContent = '${marker}'
  const input = document.createElement('input'); input.placeholder = 'Book title'
  const add = document.createElement('button'); add.textContent = 'Add book'
  const list = document.createElement('ul')
  const pick = document.createElement('input'); pick.type = 'file'; pick.setAttribute('aria-label', 'Import file')
  const put = () => { const v = input.value; console.log('ADDED ' + v); const li = document.createElement('li'); li.textContent = v; list.append(li); input.value = ''; ctx.notify && ctx.notify('Added ' + v) }
  add.onclick = put
  input.onkeydown = (e) => { if (e.key === 'Enter') put() }
  pick.onchange = () => console.log('PICKED ' + [...pick.files].map((f) => f.name).join(','))
  const tog = document.createElement('button'); tog.textContent = 'Compact view'; tog.setAttribute('aria-pressed', 'false')
  tog.onclick = () => tog.setAttribute('aria-pressed', String(tog.getAttribute('aria-pressed') !== 'true'))
  const ro = document.createElement('input'); ro.readOnly = true; ro.value = 'locked'; ro.setAttribute('aria-label', 'Locked field')
  el.append(b, input, add, list, pick, tog, ro)
  return () => { b.remove(); input.remove(); add.remove(); list.remove(); pick.remove(); tog.remove(); ro.remove() }
} })
ctx.registerSettingsView && ctx.registerSettingsView({ id: 'fixture-settings', mount(el) {
  const key = document.createElement('input'); key.setAttribute('aria-label', 'Fixture API key')
  const save = document.createElement('button'); save.textContent = 'Save key'; save.onclick = () => console.log('SETTINGS_SAVED ' + key.value)
  el.append(key, save)
  return () => { key.remove(); save.remove() }
} })
// 等自己弹的框:点了「Pick Dune」才跑完(11-15:以前等满 10 秒被报成「沙箱窗口还在启动」)
ctx.registerCommand({ id: 'fixture-pick', title: 'Fixture pick', async run() {
  const box = document.createElement('div'); box.setAttribute('role', 'dialog'); box.style.cssText = 'position:fixed;left:40%;top:40%;z-index:60;padding:12px;background:#fff'
  const btn = document.createElement('button'); btn.textContent = 'Pick Dune'; box.append(btn); document.body.append(box)
  await new Promise((resolve) => { btn.onclick = resolve })
  box.remove(); console.log('PICKED_FROM_DIALOG')
} })
// 一个按钮正好压在右上角通知栈底下,再弹一条常驻的通知盖住它
ctx.registerCommand({ id: 'fixture-toast', title: 'Fixture toast', run() {
  const under = document.createElement('button'); under.textContent = 'Under toast'; under.style.cssText = 'position:fixed;top:50px;right:20px;width:120px;height:30px;z-index:50'
  under.onclick = () => console.log('UNDER_TOAST_CLICKED'); document.body.append(under)
  ctx.notify('Covering toast', { level: 'error', sticky: true })
} })
// 一个按钮正好在右下角、压在首次说明条底下(11-23):插件自己报它此刻是不是真被说明条盖着,断言不会空过
ctx.registerCommand({ id: 'fixture-corner', title: 'Fixture corner', run() {
  // 说明卡 11-28 起挂在「沙箱」胶囊下面:按钮摆在它正底下(插件顶部工具条那一带,原来是右下角)
  const n = document.querySelector('[data-testid="sandbox-note"]'); const nr = n ? n.getBoundingClientRect() : { left: innerWidth - 300, top: innerHeight - 80, width: 280, height: 60 }
  const b = document.createElement('button'); b.textContent = 'Corner action'; b.style.cssText = 'position:fixed;left:' + Math.round(nr.left + nr.width / 2 - 55) + 'px;top:' + Math.round(nr.top + nr.height / 2 - 12) + 'px;width:110px;height:24px;z-index:50'
  b.onclick = () => console.log('CORNER_CLICKED'); document.body.append(b)
  const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  console.log('CORNER_COVERED ' + !!(top && top.closest('[data-testid="sandbox-note"]')) + ' note=' + !!n + ' top=' + (top ? top.tagName + '.' + top.className : '-') + ' z=' + (n ? getComputedStyle(n).zIndex : '-'))
} })
ctx.registerCommand({ id: 'fixture-ping', title: 'Fixture ping', run(a) { console.log('FIXTURE_PING ' + JSON.stringify(a || {})) } })
ctx.registerCommand({ id: 'fixture-report', title: 'Fixture report', run() { window.tangu.sandbox.action('report', 'FIXTURE_NOTE_FROM_SANDBOX') } })
ctx.registerCommand({ id: 'fixture-install', title: 'Fixture install', run(a) {
  // The command returns before the host has confirmed or replaced the plugin.
  const off = window.tangu.sandbox.onInstallResult(r => {
    if (r.origin !== 'sandbox') return
    off()
    const io = /^(EPERM|EBUSY|EACCES|ENOENT|ENOTEMPTY):/.exec(r.error || '')?.[1]
    console.log('SBX_RECEIPT ' + JSON.stringify({ ok: r.ok === true, code: r.code, io, state: r.installed?.state }))
  })
  window.tangu.sandbox.action('install', a && a.force ? 'force' : undefined)
} })
return () => {}
`
function writePlugin(source) {
  fs.mkdirSync(path.join(PLUGIN, 'node_modules', 'dep'), { recursive: true })
  fs.writeFileSync(path.join(PLUGIN, 'manifest.json'), JSON.stringify({ id: PLUGIN_ID, name: 'Sandbox fixture', version: '0.0.3', apiVersion: 1, main: 'main.js' }))
  fs.writeFileSync(path.join(PLUGIN, 'node_modules', 'dep', 'index.js'), '1')
  fs.writeFileSync(path.join(PLUGIN, 'main.js'), source)
  fs.mkdirSync(path.join(PLUGIN, 'spaces', 'fixture-shelf'), { recursive: true })
  fs.writeFileSync(path.join(PLUGIN, 'spaces', 'fixture-shelf', 'space.json'), JSON.stringify({
    id: 'fixture-shelf', name: 'Fixture shelf', icon: 'boxes', version: '1.0.0',
    layout: { main: [{ type: `plugin:${PLUGIN_ID}:fixture-view` }], left: [], right: [] }, requires: { views: [`plugin:${PLUGIN_ID}:fixture-view`] },
  }))
  fs.writeFileSync(path.join(PLUGIN, 'books.csv'), 'title\nDune\n')
  fs.writeFileSync(path.join(PLUGIN, 'next-book.csv'), 'title\nNeuromancer\n')
}

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + String(detail).slice(0, 600) : ''}`)
}
async function until(read, timeout = 20_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { const v = await read(); if (v) return v } catch { /* 途中 */ }
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}
/** 只比文件:用户那份打开对话时自己会在智库里建空的 Sessions/ 目录,与沙箱无关。 */
const listFiles = (dir) => listTree(dir).filter((p) => fs.statSync(path.join(dir, p)).isFile())
const listTree = (dir) => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); out.push(path.relative(dir, p)); if (e.isDirectory()) walk(p) } }; if (fs.existsSync(dir)) walk(dir); return out.sort() }
const WINDOWS = process.platform === 'win32'
const FOCUS = process.argv.includes('--focus') && process.platform === 'darwin'
const WINDOWS_FOREGROUND = process.argv.includes('--windows-foreground')
const KEEP_ADDON_RUNNING = process.argv.includes('--keep-addon-running')
/** 屏幕上普通层级(0)的大窗口,从前到后的属主 pid(CGWindowList 本来就按前后排;只读层级与尺寸,不要屏幕录制权限)。 */
const JXA_FRONT = `ObjC.import('CoreGraphics'); function run() { return JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))).filter((w) => w.kCGWindowLayer == 0 && w.kCGWindowBounds.Width > 300 && w.kCGWindowBounds.Height > 200).map((w) => String(w.kCGWindowOwnerPID))) }`
const frontPids = () => JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', JXA_FRONT]).toString())
/** 把某个进程真的变成前台 App(像用户点了它的窗口),再读前台是谁。只排窗口不够:前台 App 不让,后台进程的 focus 会被系统拒掉。 */
const activatePid = (pid) => execFileSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); function run(a) { $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(a[0])).activateWithOptions($.NSApplicationActivateAllWindows); delay(0.6); return String($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier) }`, String(pid)]).toString().trim()
let executable
function powershell(script, env = process.env) {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
function sandboxPids({ dir = SBX, stop = false } = {}) {
  if (!executable) return []
  const sandboxUserData = path.join(dir, 'userdata')
  if (WINDOWS) {
    const script = `$ErrorActionPreference = 'Stop'
    $profileArg = '(?:^|\\s)' + [regex]::Escape($env:FORSION_SANDBOX_PROFILE_ARG) + '(?:\\s|$)'
    Get-CimInstance Win32_Process | Where-Object {
      $_.ExecutablePath -eq $env:FORSION_SANDBOX_EXECUTABLE -and $_.CommandLine -and
      $_.CommandLine.Replace('"', '') -match $profileArg
    } | ForEach-Object { ${stop ? `
      $process = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
      if ($process) {
        try {
          [void]$process.Handle
          if ([Math]::Abs(($process.StartTime - $_.CreationDate).TotalMilliseconds) -lt 1) { $process.Kill() }
        } catch [InvalidOperationException] {} finally { $process.Dispose() }
      }` : '$_.ProcessId'} }`
    return powershell(script, {
      ...process.env, FORSION_SANDBOX_EXECUTABLE: executable, FORSION_SANDBOX_PROFILE_ARG: `--user-data-dir=${sandboxUserData}`,
    }).split(/\r?\n/).filter(Boolean)
  }
  try {
    const pattern = sandboxUserData.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return execFileSync('pgrep', ['-f', pattern], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
  } catch (e) {
    if (e.status === 1) return []
    throw e
  }
}
function cleanSandboxProcesses() {
  if (!WINDOWS) {
    for (const pid of sandboxPids()) try { process.kill(Number(pid), 'SIGKILL') } catch { /* 已退 */ }
    return
  }
  const errors = []
  for (const dir of [SBX, ADDON_SBX]) {
    try { sandboxPids({ dir, stop: true }) } catch (error) { errors.push(error) }
  }
  if (errors.length) throw new AggregateError(errors, 'Could not clean up sandbox processes')
}
async function checkWindowsForeground(app, win) {
  await win.locator('[data-sandbox-card] button.primary').waitFor({ timeout: 25_000 })
  const parentHwnd = await app.evaluate(({ BrowserWindow, screen }) => {
    const parent = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.isVisible())
    if (!parent) throw new Error('The sandbox fixture main window is missing')
    const bounds = parent.getBounds()
    const workArea = screen.getDisplayMatching(bounds).workArea
    // Keep an exposed strip for a real click even when the two windows start at the same position.
    const x = Math.max(workArea.x, bounds.x - 280)
    const y = Math.max(workArea.y, bounds.y - 180)
    if (bounds.x - x < 40 && bounds.y - y < 40) throw new Error('Move the fixture windows so that the main window has an exposed strip')
    parent.setBounds({ ...bounds, x, y: bounds.x - x >= 40 ? bounds.y : y })
    parent.on('page-title-updated', event => event.preventDefault())
    parent.setTitle('Forsion Windows sandbox foreground fixture')
    const handle = parent.getNativeWindowHandle()
    return handle.length === 8 ? Number(handle.readBigUInt64LE()) : handle.readUInt32LE()
  })
  const pids = sandboxPids().map(Number)
  if (!pids.length) throw new Error('The sandbox process is missing')
  const snapshot = (sandboxProcesses = pids) => JSON.parse(powershell(`$ErrorActionPreference = 'Stop'
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class SandboxOrder {
      [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
      [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
      [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr parent);
      [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint command);
      [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
      [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr hwnd, int index);
      [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
      [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
      [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    }'
    $seen = [Collections.Generic.HashSet[long]]::new()
    $rank = 0; $parent = 0; $child = 0; $topmost = $false; $childHwnd = 0
    $pids = @(${sandboxProcesses.join(',')})
    for($h = [SandboxOrder]::GetTopWindow([IntPtr]::Zero); $h -ne [IntPtr]::Zero -and $seen.Add($h.ToInt64()); $h = [SandboxOrder]::GetWindow($h, 2)) {
      $rank++
      if ($h.ToInt64() -eq ${parentHwnd}) { $parent = $rank }
      [uint32]$owner = 0
      [void][SandboxOrder]::GetWindowThreadProcessId($h, [ref]$owner)
      if (!$child -and $owner -in $pids -and [SandboxOrder]::IsWindowVisible($h)) {
        $rect = [SandboxOrder+Rect]::new()
        if (![SandboxOrder]::IsIconic($h) -and (![SandboxOrder]::GetWindowRect($h, [ref]$rect) -or $rect.right - $rect.left -lt 220 -or $rect.bottom - $rect.top -lt 160)) { continue }
        $child = $rank
        $childHwnd = $h.ToInt64()
        $topmost = ([SandboxOrder]::GetWindowLongW($h, -20) -band 8) -ne 0
      }
    }
    $foreground = [SandboxOrder]::GetForegroundWindow().ToInt64()
    @{ mainForeground=($foreground -eq ${parentHwnd}); sandboxForeground=($childHwnd -ne 0 -and $foreground -eq $childHwnd); minimized=[SandboxOrder]::IsIconic([IntPtr]$childHwnd); main=$parent; sandbox=$child; topmost=$topmost } | ConvertTo-Json -Compress`))
  const started = snapshot()
  if (!started.mainForeground) throw new Error(`Tool start displaced the foreground main window: ${JSON.stringify(started)}`)
  console.log('Click the sandbox, then the exposed strip of the main fixture to bring it above the sandbox.')
  const before = await until(() => {
    const s = snapshot()
    return s.mainForeground && s.main && s.sandbox && s.main < s.sandbox && s
  }, 120_000)
  if (!before) throw new Error(`The main fixture never covered the sandbox in the foreground: ${JSON.stringify(snapshot())}`)
  console.log('Before:', JSON.stringify(before))
  await win.evaluate(() => document.addEventListener('click', event => {
    if (event.isTrusted && document.hasFocus() && event.target.closest?.('[data-sandbox-card] button.primary')) console.log('WINDOWS_SANDBOX_SHOW')
  }, true))
  const assertRaised = async (label, read = snapshot) => {
    const after = await until(() => {
      const s = read()
      return s.sandboxForeground && s.main && s.sandbox < s.main && !s.topmost && !s.minimized && s
    }, 20_000)
    if (!after) throw new Error(`${label} did not raise a normal sandbox window: ${JSON.stringify(read())}`)
    console.log(`PASS: ${label} raised the sandbox without leaving it topmost.`, JSON.stringify(after))
  }
  const open = async label => {
    const clicked = win.waitForEvent('console', { predicate: msg => msg.text() === 'WINDOWS_SANDBOX_SHOW', timeout: 120_000 })
    console.log('READY: click Open sandbox in the conversation card.')
    await clicked
    await assertRaised(label)
  }
  await open('Trusted Show click')
  console.log('Minimize the sandbox, then activate the main fixture if needed.')
  if (!await until(() => { const s = snapshot(); return s.minimized && s.mainForeground }, 120_000)) {
    throw new Error('The sandbox was not minimized with the main fixture in the foreground')
  }
  await open('Trusted Show click from minimized')
  console.log('Click the exposed main window to prepare the reset check.')
  if (!await until(() => { const s = snapshot(); return s.mainForeground && s.main < s.sandbox }, 120_000)) {
    throw new Error('The main fixture never covered the sandbox before reset')
  }
  const replacement = () => snapshot(sandboxPids().map(Number).filter(pid => !pids.includes(pid)))
  await win.locator('[data-sandbox-card]').getByRole('button', { name: '重置数据' }).click()
  await assertRaised('Card reset', replacement)
  await win.evaluate(() => window.tangu.pluginSandbox.stop())
  console.log('Activate the main fixture if needed to prepare the restart check.')
  if (!await until(() => snapshot().mainForeground, 120_000)) throw new Error('The main fixture was not foreground before restart')
  await win.locator('[data-sandbox-card]').getByRole('button', { name: '重新启动' }).click()
  await assertRaised('Card restart', replacement)
}
const saveShot = (name, dataUrl) => { if (SHOT_DIR && dataUrl) { fs.mkdirSync(SHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(SHOT_DIR, name), Buffer.from(dataUrl.split(',')[1], 'base64')) } }

async function main() {
  if (KEEP_ADDON_RUNNING && (!WINDOWS || WINDOWS_FOREGROUND)) {
    throw new Error('--keep-addon-running requires the regular Windows sandbox check')
  }
  if (WINDOWS_FOREGROUND && (!WINDOWS || !process.env.STAGE_ELECTRON || process.env.FORSION_TEST_DESKTOP === 'left')) {
    throw new Error('Foreground checks require Windows, an isolated STAGE_ELECTRON, and normal window placement')
  }
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) { console.error('缺 out/main/main.js —— 先跑 npm run build'); process.exit(1) }
  writePlugin(mainJs('SBX_MARK_ONE'))
  fs.mkdirSync(VAULT, { recursive: true })
  fs.writeFileSync(path.join(VAULT, 'mine.md'), '# my note\n')
  fs.mkdirSync(`${UD}-dev`, { recursive: true })
  fs.writeFileSync(path.join(`${UD}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ localVault: VAULT, lastVault: VAULT }))
  // 15b、15h 要验证宿主关闭拓展时，拓展沙箱仍能独立运行。新建的宿主默认开启。
  fs.writeFileSync(path.join(`${UD}-dev`, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', pluginAddonsEnabled: false }))
  const vaultBefore = listFiles(VAULT)

  // 引擎这头:client_cmd 的 claim / result 走 /inquiries/cc_*(契约 phone-control.md §3.2),这里记下来对答案
  const claims = []
  const results_ = []
  const ACK = 'cc_check_1'
  const body = JSON.stringify({ v: 1, runId: 'r1', sessionId: 'sbx-s1', ackId: ACK, ns: 'plugin', op: 'start', args: { dir: PLUGIN }, iat: Date.now(), target: { kind: 'origin' } })
  const stub = await startStubEngine({
    sessions: [{ id: 'sbx-s1', title: 'Sandbox check', summary: '', model_id: 'm1', archived: false, emoji: null, agent_config: null, project_path: '/tmp/sbx-demo', project_name: 'sbx-demo', created_at: '2026-10-23 09:00:00', updated_at: '2026-10-23 09:00:00' }],
    messages: [],
    override: async ({ path: p, method, body: read }) => {
      if (method !== 'POST' || !p.includes('/inquiries/cc_')) return undefined
      const b = await read()
      if (b.phase === 'claim') { claims.push(b); return { ok: true, nonce: 'nonce-1', execMs: 90_000 } }
      if (b.phase === 'result') { results_.push(b); return { ok: true } }
      return { __code: 410, body: { detail: 'gone' } }
    },
  })

  const errs = []
  let app
  try {
    app = await electron.launch({
      args: [`--user-data-dir=${UD}`, '--lang=zh-CN', ROOT],
      cwd: ROOT,
      ...(process.env.STAGE_ELECTRON ? { executablePath: process.env.STAGE_ELECTRON } : {}),
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, ELECTRON_DISABLE_SECURITY_WARNINGS: '1', FORSION_HARNESS_SANDBOX_CONFIRM: '0',
        ...(WINDOWS_FOREGROUND ? { TANGU_HARNESS_QUIET: '0' } : {}) },
      timeout: 45_000,
    })
    executable = await app.evaluate(() => process.execPath)
    const win = await app.firstWindow()
    win.setDefaultTimeout(15_000)
    win.on('pageerror', (e) => errs.push(String((e && e.message) || e)))
    await win.setViewportSize({ width: 1500, height: 900 })
    await win.waitForSelector('#root', { state: 'attached', timeout: 45_000 })
    if (!await skipOnboarding(win, 30_000)) throw new Error('The main window did not leave onboarding')
    await win.waitForSelector('.dv-groupview', { timeout: 45_000 })
    // 确认框在台架里自动点「安装」(第 0 个按钮);别的对话框不受影响
    // 记下用户那份主窗上弹了几次安装确认框:从沙箱窗口点的安装不该弹在这里(11-28 方案 A)
    await app.evaluate(({ dialog }) => { globalThis.__sbxInstallBoxes = 0; const orig = dialog.showMessageBox; dialog.showMessageBox = async (w, o) => ((o && o.title) === '安装插件' || (o && o.title) === 'Install plugin' ? (globalThis.__sbxInstallBoxes++, { response: 0, checkboxChecked: false }) : orig.call(dialog, w, o)) })
    const hostBoxes = () => app.evaluate(() => globalThis.__sbxInstallBoxes)

    check('0 用户那份声明了 plugin.sandbox(桌面能力面装上了)',
      await win.evaluate(() => !!window.tangu?.pluginSandbox && !window.tangu?.sandbox))

    // ── 1 走一遍真实的 run:工具调用 → client_cmd → 渲染层 claim → 主进程起沙箱 → result ──
    // 用户这份换成非缺省的主题色:沙箱首屏要跟上(能力面每次 exec 带上 forsion_theme* 键)
    await win.evaluate(() => localStorage.setItem('forsion_theme_skin', 'coral'))
    await win.evaluate(() => {
      const b = [...document.querySelectorAll('button.rb-space')].find((x) => /Agent|Tangu/.test(x.getAttribute('aria-label') || x.getAttribute('title') || x.textContent || ''))
      b?.click()
    })
    await win.waitForTimeout(1500)
    const leftToggle = win.locator('.dv-edge-toggle.dv-edge-left')
    if (await leftToggle.getAttribute('aria-pressed') === 'false') await leftToggle.click()
    await win.locator('.t2s-srow', { hasText: 'Sandbox check' }).first().click()
    await win.waitForTimeout(900)
    const embedded = (st) => `Running: plugin "Sandbox fixture" 0.0.3.\n<sandbox-status>${JSON.stringify(st)}</sandbox-status>`
    // 真引擎这时阻塞在 requestClientAction 上:run 挂住,等 result 到了再收尾(stub.finish)
    stub.script([
      { type: 'tool_call', delay: 100, payload: { id: 'ts1', name: 'plugin_sandbox', arguments: JSON.stringify({ action: 'start', path: PLUGIN }) } },
      { type: 'client_cmd', delay: 100, payload: { ackId: ACK, ns: 'plugin', body } },
      { type: '__hold' },
    ])
    const ta = win.locator('.t2c-ta').first()
    await ta.click(); await ta.fill('try the plugin in the sandbox')
    if (WINDOWS_FOREGROUND && !await win.evaluate(() => document.hasFocus())) {
      throw new Error('The main fixture must be in the foreground before tool start')
    }
    await win.keyboard.press('Enter')

    const res = await until(() => results_[0], 75_000)
    const st = res && res.text ? JSON.parse(res.text) : null
    const digest = crypto.createHash('sha256').update(body, 'utf8').digest('hex')
    check('1a 渲染层按契约 claim:digest = body 的 sha256,claimant 合规', claims[0] && claims[0].digest === digest && /^[A-Za-z0-9_-]{16,64}$/.test(claims[0].claimant || ''), JSON.stringify(claims[0] || null))
    check('1b result 回到引擎:ok、running、视图注册了、插件自己的 console 在、带 JPEG 截图',
      res && res.ok === true && res.nonce === 'nonce-1' && st?.state === 'running' && st.views.includes('fixture-view')
      && st.logs.some((l) => l.text.includes('SBX_MARK_ONE')) && /^data:image\/jpeg;base64,/.test(res.image || ''),
      JSON.stringify({ ok: res && res.ok, state: st?.state, views: st?.views, logs: st?.logs?.slice(-3), image: (res?.image || '').slice(0, 30), error: res?.error }))
    // 11-15:新功能(settings / window / allowPending)只在桌面声明 v2 时引擎才发 —— 声明要真随 run 发出去,不然引擎永远当它是老桌面
    const caps = stub.seen.runs[0]?.clientCapabilities || []
    check('1d 起 run 时声明了 plugin.sandbox 与 plugin.sandbox-v2', caps.includes('plugin.sandbox') && caps.includes('plugin.sandbox-v2'), JSON.stringify(caps))
    check('1c 外观跟着用户那份:沙箱首屏的主题色 = 用户这份的(coral)', !!st?.logs.some((l) => l.text === 'SBX_SKIN coral'), JSON.stringify(st?.logs?.filter((l) => l.text.startsWith('SBX_SKIN'))))
    saveShot('sandbox-window.jpg', res?.image)
    if (st) stub.finish('r1', [{ type: 'tool_result', payload: { id: 'ts1', name: 'plugin_sandbox', result: embedded(st), elapsedMs: 5000 } }, { type: 'done', payload: {} }])
    if (WINDOWS_FOREGROUND) {
      try {
        if (results.some(r => !r.ok)) throw new Error('The sandbox fixture did not start cleanly')
        await checkWindowsForeground(app, win)
      } finally {
        await win.evaluate(() => window.tangu.pluginSandbox.stop()).catch(() => {})
        const fixtureProcess = app.process()
        const exited = () => fixtureProcess.exitCode !== null || fixtureProcess.signalCode !== null
        await app.evaluate(({ app }) => { setImmediate(() => app.exit(0)) }).catch(() => {})
        if (!await until(exited, 5000)) {
          fixtureProcess.kill()
          if (!await until(exited, 5000)) throw new Error('The isolated main fixture did not exit')
        }
        app = null
      }
      return
    }

    // ── 2 隔离 ──
    const cfg = JSON.parse(fs.readFileSync(path.join(SBX, 'userdata-dev', 'tangu-desktop-config.json'), 'utf8'))
    check('2 隔离:沙箱的数据都在 sandbox/<id> 下,引擎指向死端口;用户这份的智库没多一个文件',
      fs.existsSync(path.join(SBX, 'home')) && fs.existsSync(path.join(SBX, 'vault')) && cfg.mode === 'external' && /127\.0\.0\.1:1$/.test(cfg.backendUrl)
      && JSON.stringify(listFiles(VAULT)) === JSON.stringify(vaultBefore) && sandboxPids().length > 0,
      JSON.stringify({ vault: listTree(VAULT), sbx: fs.readdirSync(SBX), pids: sandboxPids() }))

    const exec = (op, args = {}) => win.evaluate(([o, a]) => window.tangu.pluginSandbox.exec(o, a, { sessionId: 'sbx-s1', ui: { storage: {} } }), [op, args])
    const status = async () => { const r = await exec('status'); return r.ok ? JSON.parse(r.text) : null }

    // ── 3 保存即重载 ──
    writePlugin(mainJs('SBX_MARK_TWO'))
    const two = await until(async () => { const s = await status(); return s && s.logs.some((l) => l.text.includes('SBX_MARK_TWO')) && s.loads >= 2 && s }, 25_000)
    check('3 保存即重载:新标记出现、loads 增加', !!two, JSON.stringify(two ? { loads: two.loads } : await status()))

    // ── 4 命令 + 报告问题 ──
    const ping = await exec('command', { command: 'fixture-ping', args: { n: 7 } })
    const pinged = await until(async () => (await status())?.logs.some((l) => l.text.includes('FIXTURE_PING {"n":7}')), 10_000)
    const missing = await exec('command', { command: 'nope' })
    check('4a 在沙箱里跑插件命令(参数原样到);不存在的命令回可用列表', ping.ok && pinged && /fixture-ping/.test(missing.error || ''), JSON.stringify({ ping: ping.error, missing: missing.error }))
    await exec('command', { command: 'fixture-report' })
    const drafted = await until(async () => (await ta.inputValue().catch(() => '')).includes('FIXTURE_NOTE_FROM_SANDBOX'), 10_000)
    check('4b 沙箱窗口里「报告问题」→ 回到发起的对话,话放进输入框', drafted, await ta.inputValue().catch(() => ''))

    // ── 11 纯净沙箱:插件的 Space 在、落在它上面;Ribbon 上没有内置 Space;没播种内置插件 ──
    const landed = await until(async () => { const s = await status(); return s && s.spaces.includes('fixture-shelf') && s.activeSpace === 'fixture-shelf' && s }, 20_000)
    check('11a 插件带的 Space 列出来了,沙箱就落在它上面', !!landed, JSON.stringify(landed || await status()))
    const outline = await exec('read', {})
    const outlineText = outline.ok ? JSON.parse(outline.text).action?.outline || '' : ''
    const builtinSpaces = ['主页', 'Tangu', '笔记', '日历', '收件箱', 'Agents', 'Home', 'Notes', 'Calendar', 'Inbox'].filter((n) => new RegExp(`"${n}"`).test(outlineText))
    check('11b Ribbon 上只剩插件自己的 Space(大纲里没有内置 Space 的按钮)', outline.ok && /Fixture shelf/.test(outlineText) && builtinSpaces.length === 0, JSON.stringify({ builtinSpaces, head: outlineText.slice(0, 400), err: outline.error }))
    const seeded = fs.existsSync(path.join(SBX, 'home', 'plugins')) ? fs.readdirSync(path.join(SBX, 'home', 'plugins')).filter((n) => !n.startsWith('.')) : []
    check('11c 沙箱 home 里没播种内置插件(被测插件没点名要)', seeded.length === 0, JSON.stringify(seeded))
    // 11-20 沙箱条住进右上角浮钮组(没有外层 .sbx-chrome 了):宿主的重置 / 报告 / 安装照样不进大纲,agent 点不到「重置」清数据
    const hostLeak = ['重置', '报告问题', '安装', 'Reset', 'Report a problem', 'Install'].filter((n) => new RegExp(`\\] button "${n}"`).test(outlineText))
    check('11d 沙箱条(重置 / 报告问题 / 安装)不在 agent 的大纲里', outline.ok && hostLeak.length === 0, JSON.stringify({ hostLeak }))
    // 观感:右栏打开时沙箱条和浮钮组一起让位,不压右栏标签(SHOT_DIR 才截)
    const rightRef = (outlineText.match(/\[(e\d+)\] button "[^"]*(右侧栏|right panel)/i) || [])[1]
    if (SHOT_DIR && rightRef) {
      const opened = await exec('click', { target: rightRef })
      saveShot('sandbox-right-open.jpg', opened.image || (await exec('screenshot')).image)
      const ref2 = (JSON.parse((await exec('read', {})).text).action?.outline.match(/\[(e\d+)\] button "[^"]*(右侧栏|right panel)/i) || [])[1]
      if (ref2) await exec('click', { target: ref2 })
    }

    // ── 12 在沙箱里动手 ──
    const act = async (op, args) => { const r = await exec(op, args); return { r, a: r.ok && r.text ? JSON.parse(r.text).action : null } }
    check('12a read:大纲里有带引用的输入框(按 placeholder 叫)和按钮', /\[e\d+\] input "Book title"/.test(outlineText) && /\[e\d+\] button "Add book"/.test(outlineText), outlineText.slice(0, 600))
    const before = (await exec('screenshot')).image
    const typed = await act('type', { target: 'css:input[placeholder="Book title"]', text: 'Dune' })
    const clicked = await act('click', { target: 'Add book' })
    check('12b type + click:回执里有插件新写的 console(ADDED Dune)和提示,带一张新截图(和点之前那张不同)',
      typed.r.ok && !typed.r.error && clicked.r.ok && !clicked.r.error && clicked.a?.newLogs?.some((l) => l.text === 'ADDED Dune')
      && clicked.a?.newNotices?.some((n) => /Added Dune/.test(n)) && /^data:image\/jpeg/.test(clicked.r.image || '') && clicked.r.image !== before,
      JSON.stringify({ typed: typed.r.error || typed.a?.did, clicked: clicked.r.error || clicked.a, sameShot: clicked.r.image === before }))
    saveShot('sandbox-after-click.jpg', clicked.r.image)
    await act('type', { target: 'css:input[placeholder="Book title"]', text: 'Neuromancer' })
    const pressed = await act('press', { key: 'Enter' })
    check('12c press Enter:输入框里按回车,插件的 keydown 收到', pressed.a?.newLogs?.some((l) => l.text === 'ADDED Neuromancer'), JSON.stringify(pressed.r.error || pressed.a))
    const armed = await act('files', { paths: ['books.csv'] })
    const picked = await act('click', { target: 'Import file' })
    check('12d files 备好路径 → 点 <input type=file> 不弹系统框,插件直接拿到 books.csv', armed.r.ok && !armed.r.error && picked.a?.newLogs?.some((l) => l.text === 'PICKED books.csv'),
      JSON.stringify({ armed: armed.r.error || armed.a?.did, picked: picked.r.error || picked.a?.newLogs }))
    const outside = await act('files', { paths: [path.join(home, 'vault', 'mine.md')] })
    const miss = await act('click', { target: 'No such button anywhere' })
    check('12e 负对照:沙箱外的路径不收;点不存在的东西 → 报找不到,不乱点', /not usable/.test(outside.r.error || '') && /nothing visible says/.test(miss.r.error || ''), JSON.stringify({ outside: outside.r.error, miss: miss.r.error }))
    if (process.platform === 'win32') {
      const junction = path.join(PLUGIN, 'external-junction')
      fs.symlinkSync(VAULT, junction, 'junction')
      try {
        const escaped = await act('files', { paths: [path.join(junction, 'mine.md')] })
        check('12g Windows: a junction cannot bypass the sandbox boundary', /not usable/.test(escaped.r.error || ''))
        const nextBook = path.join(PLUGIN, 'next-book.csv')
        const namespaced = await act('files', { paths: [path.toNamespacedPath(nextBook)] })
        const pickedAgain = await act('click', { target: 'Import file' })
        check('12h Windows: the extended-length path can pick an in-sandbox file',
          namespaced.r.ok && !namespaced.r.error && pickedAgain.a?.newLogs?.some((l) => l.text === 'PICKED next-book.csv'),
          JSON.stringify({ armed: namespaced.r.error || namespaced.a?.did, picked: pickedAgain.r.error || pickedAgain.a?.newLogs }))
      } finally { fs.unlinkSync(junction) }
    }

    // 改 space.json(换个名字)= 换配方:旧的先注销、活动 Space 会被挪走,重载完要回到它上面(Codex 评审)
    const sj = path.join(PLUGIN, 'spaces', 'fixture-shelf', 'space.json')
    fs.writeFileSync(sj, fs.readFileSync(sj, 'utf8').replace('Fixture shelf', 'Fixture shelf 2'))
    const back = await until(async () => { const s = await status(); const o = await exec('read', {}); return s?.activeSpace === 'fixture-shelf' && o.ok && /Fixture shelf 2/.test(JSON.parse(o.text).action?.outline || '') && s }, 20_000)
    const sw = await act('space', { space: 'Fixture shelf 2' })
    check('12f 改了 space.json → 重载后还在这个插件 Space 上;按显示名字也切得过去', !!back && sw.r.ok && !sw.r.error, JSON.stringify({ active: (await status())?.activeSpace, space: sw.r.error || sw.a?.target }))

    // ── 14 (11-15)看得出状态、被通知盖住先关掉、命令等自己的框不算没起来、设置窗口够得着 ──
    const states = await act('read', {})
    const stateText = states.a?.outline || ''
    check('14a read:开关按钮报按没按下,只读的框报 read-only',
      /\[e\d+\] button "Compact view" \(not pressed[,)]/.test(stateText) && /\[e\d+\] input "Locked field" \(read-only/.test(stateText), stateText.slice(0, 800))
    await act('click', { target: 'Compact view' })
    const toggled = (await act('read', {})).a?.outline || ''
    check('14b 点了开关之后再读 → (pressed)', /button "Compact view" \(pressed[,)]/.test(toggled), toggled.slice(0, 800))
    // 老引擎不带 allowPending:照旧等它跑完;等不完说「命令没跑完」,不说「窗口还在启动」
    const old = await exec('command', { command: 'fixture-pick' })
    const oldPicked = await act('click', { target: 'Pick Dune' })
    check('14c 老引擎(不带 allowPending)→ 照旧等满再报,说的是命令没跑完、可能在等框;框里点完照样跑完',
      /the command did not finish within 10s: it may be waiting on a dialog/.test(old.error || '') && !/still starting/.test(old.error || '') && oldPicked.a?.newLogs?.some((l) => l.text === 'PICKED_FROM_DIALOG'),
      JSON.stringify({ error: old.error, picked: oldPicked.r.error || oldPicked.a?.newLogs }))
    const t0 = Date.now()
    const waiting = await exec('command', { command: 'fixture-pick', allowPending: true })
    const waitMs = Date.now() - t0
    check('14d 新引擎(allowPending)→ 几秒内回「开始了、还在跑」(command.pending),不报错',
      waiting.ok && !waiting.error && JSON.parse(waiting.text).command?.pending === true && waitMs < 6000, JSON.stringify({ ms: waitMs, error: waiting.error, command: waiting.text && JSON.parse(waiting.text).command }))
    const picked2 = await act('click', { target: 'Pick Dune' })
    check('14d2 接着在它弹的框里点 → 命令跑完', picked2.a?.newLogs?.some((l) => l.text === 'PICKED_FROM_DIALOG'), JSON.stringify(picked2.r.error || picked2.a))
    // 通知和首次说明可能盖住同一个位置。先验一次性的说明卡，再弹通知，避免点通知下面的按钮时把说明也收起。
    await exec('command', { command: 'fixture-corner' })
    const covered = await until(async () => (await status())?.logs?.find((l) => l.text.startsWith('CORNER_COVERED'))?.text, 5000)
    const cornerClick = await act('click', { target: 'Corner action' })
    check('14e2 被测插件的按钮压在「这是沙箱」说明卡(胶囊下面)底下 → 说明卡先收起,点到的是插件的按钮(11-23;11-28 挪到胶囊下)',
      /^CORNER_COVERED true/.test(covered || '') && cornerClick.a?.newLogs?.some((l) => l.text === 'CORNER_CLICKED') && !/on top of it/.test(cornerClick.a?.target || ''),
      JSON.stringify({ covered, click: cornerClick.r.error || cornerClick.a }))
    await exec('command', { command: 'fixture-toast' })
    await until(async () => (await status())?.notices?.some((n) => n.text.includes('Covering toast')), 5000)
    const underToast = await act('click', { target: 'Under toast' })
    check('14e 目标被通知盖住 → 先关掉通知再点,点到的是目标,回执说了关过通知',
      underToast.a?.newLogs?.some((l) => l.text === 'UNDER_TOAST_CLICKED') && /notification was covering it/.test(underToast.a?.did || '') && /Covering toast/.test(underToast.a?.target || ''),
      JSON.stringify(underToast.r.error || underToast.a))
    const noSettings = await act('read', { window: 'settings' })
    const opened = await act('settings', {})
    const settingsText = opened.a?.outline || ''
    check('14f settings:设置窗口没开时按 window 读 → 说没开;settings 打开插件详情页,大纲里是 s 引用、看得到插件自绘面板,带截图',
      /settings window is not open/.test(noSettings.r.error || '') && opened.r.ok && !opened.r.error && /\[s\d+\] input "Fixture API key"/.test(settingsText) && /^data:image\/jpeg/.test(opened.r.image || ''),
      JSON.stringify({ no: noSettings.r.error, err: opened.r.error, did: opened.a?.did, outline: settingsText.slice(0, 600) }))
    saveShot('sandbox-settings.jpg', opened.r.image)
    const keyRef = (settingsText.match(/\[(s\d+)\] input "Fixture API key"/) || [])[1]
    const typedKey = await act('type', { target: keyRef || 'Fixture API key', text: 'abc123' })
    const savedKey = await act('click', { target: 'Save key', window: 'settings' })
    const wrongWin = await act('click', { target: keyRef || 's1', window: 'main' })
    check('14g 在设置窗口里动手:s 引用自己找到那扇窗,window "settings" 按字找;插件 console 回来了;s 引用拿到主窗去点 → 报错不乱点',
      typedKey.r.ok && !typedKey.r.error && /settings window/.test(typedKey.a?.did || '') && savedKey.a?.newLogs?.some((l) => l.text === 'SETTINGS_SAVED abc123') && /comes from the settings window/.test(wrongWin.r.error || ''),
      JSON.stringify({ typed: typedKey.r.error || typedKey.a?.did, saved: savedKey.r.error || savedKey.a, wrong: wrongWin.r.error }))
    const shotSettings = await exec('screenshot', { window: 'settings' })
    const closedSettings = await act('settings', { close: true })
    const afterClose = await act('read', { window: 'settings' })
    check('14h 设置窗口截图;close 关掉之后再按 window 读 → 说没开', /^data:image\/jpeg/.test(shotSettings.image || '') && /closed the settings window/.test(closedSettings.a?.did || '') && /not open/.test(afterClose.r.error || ''),
      JSON.stringify({ shot: (shotSettings.image || '').slice(0, 30), shotErr: shotSettings.error, closed: closedSettings.r.error || closedSettings.a?.did, after: afterClose.r.error }))

    // ── 6 对话卡 ──
    const card = await until(() => win.locator('[data-sandbox-card]').first().isVisible().catch(() => false), 30_000)
    if (SHOT_DIR && card) await win.locator('[data-sandbox-card]').first().screenshot({ path: path.join(SHOT_DIR, 'sandbox-card.png') })
    const cardText = card ? await win.locator('[data-sandbox-card]').first().textContent() : ''
    check('6 对话卡:工具结果画成沙箱卡,带「打开沙箱窗口」', card && /Sandbox fixture/.test(cardText) && await win.locator('[data-sandbox-card] button.primary').count() === 1, cardText)

    // ── 13 右栏沙箱卡(摘要栏):只在发起的对话里,最近一张截图当缩略图 ──
    const railSel = '.t2-tsum [data-card="sandbox"]'
    const rail = await until(() => win.locator(railSel).first().isVisible().catch(() => false), 15_000)
    const railText = rail ? await win.locator(railSel).first().textContent() : ''
    const railImg = rail ? await until(() => win.locator(`${railSel} img`).count().then((n) => n === 1), 8_000) : false
    if (SHOT_DIR && rail) await win.locator(railSel).first().screenshot({ path: path.join(SHOT_DIR, 'sandbox-rail.png') })
    check('13a 右栏沙箱卡:在发起的对话里出现,带缩略图、运行中、最近一步', rail && railImg && /运行中/.test(railText) && /最近一步/.test(railText), railText)
    if (process.env.SBX_HOLD) {
      // 走查的人要的是「刚起好、用户第一次看到」的样子:父窗抬回普通层、排到前面
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.isVisible()); w.setAlwaysOnTop(false); w.show() })
      console.log(`HOLD ${path.join(home, 'kick')}`)
      await until(() => fs.existsSync(path.join(home, 'kick')), 30 * 60_000)
    }

    // ── 5 setup 抛错 ──
    writePlugin(`throw new Error('SBX_SETUP_EXPLODED')\n`)
    const failed = await until(async () => { const s = await status(); return s && s.state === 'failed' && (s.setupError || '').includes('SBX_SETUP_EXPLODED') && s }, 25_000)
    check('5 setup 抛错 → failed,带原文', !!failed, JSON.stringify(await status()))
    writePlugin(mainJs('SBX_MARK_THREE'))
    await until(async () => (await status())?.state === 'running', 25_000)

    // ── 7 安装 ──
    const live7 = () => win.evaluate(() => window.tangu.pluginSandbox.state())
    const before7 = await until(async () => { const l = await live7(); return l?.installed?.state === 'none' && l }, 8_000)
    check('7a 还没装:状态 installed = none,工具结果里也带着', !!before7 && (await status())?.installed?.state === 'none', JSON.stringify((await live7())?.installed))
    const inst = await win.evaluate(() => window.tangu.pluginSandbox.install())
    check('7 安装到我的 Forsion:plugins/<id> 出现,不带 node_modules', inst.ok && fs.existsSync(path.join(home, 'plugins', PLUGIN_ID, 'main.js')) && !fs.existsSync(path.join(home, 'plugins', PLUGIN_ID, 'node_modules')), JSON.stringify(inst))
    check('7b 装完 → installed = same(实时状态);主窗上弹过一次确认框', inst.installed?.state === 'same' && (await live7())?.installed?.state === 'same' && await hostBoxes() === 1, JSON.stringify({ inst, boxes: await hostBoxes() }))
    const cardDone = await until(async () => { const tx = await win.locator('[data-sandbox-card]').first().textContent().catch(() => ''); return /已安装/.test(tx) && /在我的 Forsion 打开/.test(tx) && !/安装到我的 Forsion/.test(tx) }, 8_000)
    check('7c 对话卡变成「已安装」,按钮换成「在我的 Forsion 打开」,不再有「安装到我的 Forsion」', cardDone, await win.locator('[data-sandbox-card]').first().textContent().catch(() => 'no card'))
    const again7 = await win.evaluate(() => window.tangu.pluginSandbox.install())
    check('7d 装的就是这一份再点安装 → 不弹框、不重装(code same)', again7.ok === false && again7.code === 'same' && await hostBoxes() === 1, JSON.stringify({ again: again7, boxes: await hostBoxes() }))
    // 从沙箱窗口点(插件命令替用户点顶条的按钮):带 force 才重装;确认框在沙箱进程那边弹(台架让它直接回 0 号按钮「安装」),主窗不弹
    const installedMain = path.join(home, 'plugins', PLUGIN_ID, 'main.js')
    // CopyFile can preserve the source mtime on Windows. Mark the installed fixture explicitly so a successful
    // replacement always has a different timestamp, even when the source and first installation matched.
    const mark = new Date('2000-01-01T00:00:00Z')
    fs.utimesSync(installedMain, mark, mark)
    const mtime0 = fs.statSync(installedMain).mtimeMs
    const childInstall = await exec('command', { command: 'fixture-install', args: { force: true } })
    // Wait for the child receipt before inspecting files. The installer renames the directory twice.
    const receipt = await until(async () => {
      const entry = (await status())?.logs?.find(l => l.text.startsWith('SBX_RECEIPT '))
      return entry && JSON.parse(entry.text.slice('SBX_RECEIPT '.length))
    }, 10_000)
    const reinstalled = await until(() => {
      const state = fs.statSync(installedMain, { throwIfNoEntry: false })
      return !!state && state.mtimeMs !== mtime0 && fs.readFileSync(installedMain).equals(fs.readFileSync(path.join(PLUGIN, 'main.js')))
    }, 10_000)
    check('7e 沙箱窗口里点的(重新)安装:确认在沙箱那边,用户那份主窗上没弹框,照样装上',
      childInstall.ok && receipt?.ok && receipt.state === 'same' && reinstalled && await hostBoxes() === 1,
      JSON.stringify({ command: childInstall.ok, receipt, reinstalled, boxes: await hostBoxes() }))
    if (SHOT_DIR) { await win.waitForTimeout(600); const sh = await exec('screenshot'); saveShot('sandbox-install-receipt.jpg', sh.image) }
    writePlugin(mainJs('SBX_MARK_FOUR'))
    const older7 = await until(async () => { const l = await live7(); return l?.installed?.state === 'older' && l }, 25_000)
    const cardUpdate = older7 && await until(async () => /更新到我的 Forsion/.test(await win.locator('[data-sandbox-card]').first().textContent().catch(() => '')), 8_000)
    check('7f 改了插件(保存即重载)→ installed = older,卡片的按钮叫「更新到我的 Forsion」', !!older7 && !!cardUpdate, JSON.stringify((await live7())?.installed))
    if (SHOT_DIR && cardDone) await win.locator('[data-sandbox-card]').first().screenshot({ path: path.join(SHOT_DIR, 'sandbox-card-update.png') })

    // ── 9 负对照 ──
    const notPlugin = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-plugsbx-not-'))
    const bad = await exec('start', { dir: notPlugin })
    check('9 负对照:不是插件的文件夹 → invalid_args;原来那个沙箱照旧在', bad.ok === false && bad.code === 'invalid_args' && (await status())?.pluginId === PLUGIN_ID, JSON.stringify(bad))

    // ── 10 打开沙箱窗口:第一次 + 被盖住之后再点一次 ──
    if (FOCUS) {
      await win.evaluate(() => window.tangu.pluginSandbox.show())
      await win.waitForTimeout(1000)
      const first = frontPids()
      // 像用户回到自己那份 Forsion:父窗抬回普通层、排到最前,盖住沙箱窗口
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.isVisible()); w.setAlwaysOnTop(false); w.showInactive() })
      const activeApp = activatePid(app.process().pid)
      await win.waitForTimeout(800)
      const covered = frontPids()
      await win.evaluate(() => window.tangu.pluginSandbox.show())
      await win.waitForTimeout(1000)
      const again = frontPids()
      const pids = sandboxPids(), parent = String(app.process().pid)
      check('10a 打开沙箱窗口(第一次)→ 沙箱窗口在屏幕最前', pids.includes(first[0]), JSON.stringify({ front: first.slice(0, 3), pids }))
      check('10b 被盖住之后再点一次 → 还是回到最前', covered[0] !== again[0] && pids.includes(again[0]), JSON.stringify({ activeApp, covered: covered.slice(0, 3), again: again.slice(0, 3), parent, pids }))
      // 用户在界面上点「重置数据」(卡片 / Coding Studio / 沙箱窗口):新起的那份要出现在最前,不能压在所有窗口下面
      await win.evaluate(() => window.tangu.pluginSandbox.reset())
      await win.waitForTimeout(1500)
      const afterReset = frontPids(), pids2 = sandboxPids()
      check('10c 界面上点了重置 → 新起的沙箱窗口在最前', pids2.includes(afterReset[0]), JSON.stringify({ front: afterReset.slice(0, 3), pids: pids2 }))
    }

    // ── 8 停止 ──
    await win.evaluate(() => window.tangu.pluginSandbox.stop())
    const gone = await until(() => sandboxPids().length === 0, 15_000)
    const after = await win.evaluate(() => window.tangu.pluginSandbox.state())
    check('8a 停止 → 子进程退出,状态 running:false', gone && after.running === false, JSON.stringify({ pids: sandboxPids(), after }))
    const railStopped = await until(async () => /已停止/.test(await win.locator(railSel).first().textContent().catch(() => '')) && /重新启动/.test(await win.locator(railSel).first().textContent().catch(() => '')), 8_000)
    if (SHOT_DIR && railStopped) await win.locator(railSel).first().screenshot({ path: path.join(SHOT_DIR, 'sandbox-rail-stopped.png') })
    check('13b 停了以后右栏卡变成「已停止」+「重新启动」', railStopped, await win.locator(railSel).first().textContent().catch(() => 'no card'))
    // ── 15 (12-05)拓展:原插件从用户这份拷进沙箱,沙箱里开拓展开关;普通插件(负对照)照旧 ──
    // 负对照先看:上面一路测的是普通插件,它的沙箱 home 里没有别的包,沙箱配置里也没写拓展开关
    const plainCfg = JSON.parse(fs.readFileSync(path.join(SBX, 'userdata-dev', 'tangu-desktop-config.json'), 'utf8'))
    const plainPlugins = fs.existsSync(path.join(SBX, 'home', 'plugins')) ? fs.readdirSync(path.join(SBX, 'home', 'plugins')).filter((n) => !n.startsWith('.')) : []
    check('15a 负对照:普通插件的沙箱里没有别的包,配置里没有拓展开关(状态 addon = null 见 15g)',
      plainPlugins.length === 0 && !('pluginAddonsEnabled' in plainCfg) && !fs.existsSync(path.join(SBX, 'addon-base.json')),
      JSON.stringify({ plainPlugins, plainCfg }))
    // 用户这份装着原插件(商店目录 market-<uuid>,带一份它存的数据),拓展是本机的作品项目
    const BASE_FOLDER = 'market-0f0e5a1c-7b2d-4c8e-9a3f-1d2c3b4a5e6f'
    const baseDir = path.join(home, 'plugins', BASE_FOLDER)
    fs.mkdirSync(path.join(baseDir, 'spaces', 'base-shelf'), { recursive: true })
    fs.writeFileSync(path.join(baseDir, 'manifest.json'), JSON.stringify({ id: 'sbx-base', name: 'Sandbox base', version: '1.2.0', apiVersion: 1, main: 'main.js' }))
    fs.writeFileSync(path.join(baseDir, 'main.js'), `console.log('BASE_LOADED')
ctx.registerView({ id: 'shelf', title: 'Base shelf', mount(el) {
  const hdr = document.createElement('div'); hdr.className = 'base-hdr'
  const h = document.createElement('h2'); h.textContent = 'Base shelf view'; hdr.append(h); el.append(hdr)
  return () => hdr.remove()
} })
ctx.registerCommand({ id: 'base-ping', title: 'Base ping', run() { console.log('BASE_PING') } })
return () => {}
`)
    fs.writeFileSync(path.join(baseDir, 'spaces', 'base-shelf', 'space.json'), JSON.stringify({
      id: 'base-shelf', name: 'Base shelf', icon: 'boxes', version: '1.0.0',
      layout: { main: [{ type: `plugin:${BASE_FOLDER}:shelf` }], left: [], right: [] }, requires: { views: [`plugin:${BASE_FOLDER}:shelf`] },
    }))
    fs.mkdirSync(path.join(home, 'plugins-data', BASE_FOLDER), { recursive: true })
    fs.writeFileSync(path.join(home, 'plugins-data', BASE_FOLDER, 'data.json'), '{"secret":"BASE_DATA_STAYS_HOME"}')
    const ADDON = path.join(home, 'projects', ADDON_ID)
    fs.mkdirSync(ADDON, { recursive: true })
    fs.writeFileSync(path.join(ADDON, 'manifest.json'), JSON.stringify({ id: ADDON_ID, name: 'Base badge', version: '0.1.0', apiVersion: 2, main: 'main.js', extends: { id: 'sbx-base', minVersion: '1.0.0' } }))
    fs.writeFileSync(path.join(ADDON, 'main.js'), `console.log('ADDON_LOADED')
const shelf = ctx.base.view('shelf')
const btn = document.createElement('button'); btn.textContent = 'Badge on'; btn.onclick = () => console.log('BADGE_CLICKED')
shelf.insert('.base-hdr', btn, { id: 'badge' })
ctx.base.commands.after('base-ping', () => console.log('AFTER_PING'))
// 12-06:读沙箱窗口顶条(给人的那几块 agent 的 read 看不到,插件代码在同一个页面里读得到)
ctx.registerCommand({ id: 'badge-chrome', title: 'Badge chrome', run() {
  const bar = document.querySelector('[data-testid="sandbox-chrome"]')
  console.log('CHROME ' + JSON.stringify({ text: bar ? bar.textContent : null, titles: bar ? [...bar.querySelectorAll('button')].map((b) => b.title) : [] }))
} })
// 沙箱里的拓展算本机做的:读原插件另存的 JSON 不被拒(沙箱没拷它的数据,所以是 null)
ctx.base.data.read().then((d) => console.log('BASE_DATA ' + JSON.stringify(d)), (e) => console.log('BASE_DATA_ERR ' + (e && e.code) + ':' + (e && e.reason)))
return () => {}
`)
    const addonPids = () => sandboxPids({ dir: ADDON_SBX })
    const startedAddon = await exec('start', { dir: ADDON })
    const ast = await until(async () => { const s = await status(); return s && s.pluginId === ADDON_ID && s.state === 'running' && s.addon?.found && s.logs.some((l) => l.text === 'ADDON_LOADED') && s }, 30_000)
    check('15b 起拓展的沙箱:状态说原插件找到了(版本、目录)、用户那份开关是关的',
      startedAddon.ok && !!ast && ast.addon.base === 'sbx-base' && ast.addon.folder === BASE_FOLDER && ast.addon.version === '1.2.0' && ast.addon.hostSwitch === false,
      JSON.stringify({ err: startedAddon.error, addon: (await status())?.addon, state: (await status())?.state }))
    const addonCfg = fs.existsSync(path.join(ADDON_SBX, 'userdata-dev', 'tangu-desktop-config.json')) ? JSON.parse(fs.readFileSync(path.join(ADDON_SBX, 'userdata-dev', 'tangu-desktop-config.json'), 'utf8')) : {}
    const copied = path.join(ADDON_SBX, 'home', 'plugins', BASE_FOLDER)
    check('15c 原插件只拷了包(保留 market 目录名),不带它的数据;沙箱里开了拓展开关',
      fs.existsSync(path.join(copied, 'main.js')) && fs.existsSync(path.join(copied, 'spaces', 'base-shelf', 'space.json'))
      && !fs.existsSync(path.join(ADDON_SBX, 'home', 'plugins-data')) && !listTree(ADDON_SBX).some((p) => /data\.json$/.test(p) && fs.readFileSync(path.join(ADDON_SBX, p), 'utf8').includes('BASE_DATA_STAYS_HOME'))
      && addonCfg.pluginAddonsEnabled === true,
      JSON.stringify({ copied: listTree(copied), cfg: addonCfg }))
    // 状态的 spaces 只列被测插件(拓展)自己的,原插件的不算进去
    const madeHere = await until(async () => { const t = ((await status())?.logs || []).map((l) => l.text); return t.find((x) => x.startsWith('BASE_DATA')) }, 10_000)
    check('15c2 沙箱里的拓展算本机做的:读原插件另存的 JSON 不被拒,回 null(数据没拷进来)', madeHere === 'BASE_DATA null', String(madeHere))
    // 用户在右栏看到的那张卡(12-06 起对拓展说对话):不报「0 个视图」、不给「安装到我的 Forsion」,说叠在哪个原插件上;
    // 台架的拓展项目不在造物里 → 没有「在 Forsion 中加载」,写一行要从造物项目里加载;用户那份开关是关的 → 多一行去哪打开
    const addonRail = await until(async () => { const tx = await win.locator(railSel).first().textContent().catch(() => ''); return /叠在 sbx-base 1\.2\.0 上/.test(tx) && /要从造物项目里加载/.test(tx) && tx }, 10_000)
    console.log('ADDON_RAIL_CARD ' + (addonRail || await win.locator(railSel).first().textContent().catch(() => 'no card')))
    const switchNote = win.locator(railSel).first().locator('[data-sandbox-addon="switch"]')
    check('15h 拓展的右栏卡:说叠在原插件上、没有「N 个视图」和「安装到我的 Forsion」;不是造物项目 → 不给加载按钮、写一行说明;用户那份开关关着 → 说去哪打开',
      !!addonRail && !/安装到我的 Forsion|更新到我的 Forsion|个视图/.test(addonRail)
      && await switchNote.isVisible() && /没开「插件拓展」.*设置 › 插件 › 已安装插件.*重启/.test(await switchNote.innerText())
      && await win.locator(`${railSel} button`, { hasText: '在 Forsion 中加载' }).count() === 0,
      String(addonRail || await win.locator(railSel).first().textContent().catch(() => 'no card')))
    if (SHOT_DIR && addonRail) {
      if (await switchNote.isVisible()) await switchNote.scrollIntoViewIfNeeded()
      await win.locator(railSel).first().screenshot({ path: path.join(SHOT_DIR, 'sandbox-addon-rail-card.png') }).catch(() => {})
    }
    const landedBase = await until(async () => { const s = await status(); return s && s.spaces.length === 0 && s.activeSpace === 'base-shelf' && s }, 20_000)
    check('15d 拓展自己没有 Space → 落在原插件的 Space 上', !!landedBase, JSON.stringify({ spaces: (await status())?.spaces, active: (await status())?.activeSpace }))
    const addonRead = await until(async () => { const r = await exec('read', {}); const t = r.ok ? JSON.parse(r.text).action?.outline || '' : ''; return /Base shelf view/.test(t) && /\] button "Badge on"/.test(t) && t }, 20_000)
    check('15e 拓展在原插件的视图里插的按钮在(大纲里读得到)', !!addonRead, String(addonRead || JSON.stringify(await exec('read', {}))).slice(0, 800))
    if (SHOT_DIR) { const sh = await exec('screenshot'); saveShot('sandbox-addon-window.jpg', sh.image); await win.locator(railSel).first().screenshot({ path: path.join(SHOT_DIR, 'sandbox-addon-rail.png') }).catch(() => {}) }
    const badgeRef = ((addonRead || '').match(/\[(e\d+)\] button "Badge on"/) || [])[1]
    const badgeClick = badgeRef ? await exec('click', { target: badgeRef }) : { ok: false, error: 'no ref' }
    const badgeAct = badgeClick.ok ? JSON.parse(badgeClick.text).action : null
    const pingBase = await exec('command', { command: 'base-ping' })
    // 状态的 logs 只收被测插件(拓展)自己的 console;after 只在原动作成功后跑,所以 AFTER_PING = 原插件的命令跑成了
    const pinged15 = await until(async () => { const s = await status(); const t = (s?.logs || []).map((l) => l.text); return t.includes('AFTER_PING') && !t.includes('BASE_PING') }, 10_000)
    check('15f 点得到拓展的按钮;command 跑得动原插件的命令(拓展挂的 after 跟着跑);logs 里只有拓展自己的',
      !!badgeAct?.newLogs?.some((l) => l.text === 'BADGE_CLICKED') && pingBase.ok && !pingBase.error && pinged15,
      JSON.stringify({ click: badgeClick.error || badgeAct?.newLogs, ping: pingBase.error, logs: (await status())?.logs?.slice(-8) }))
    // 沙箱窗口顶条:拓展不给「安装」(装进 plugins/ 的不算本机做的),换成「怎么加载」;普通插件的顶条有「安装」见 7e
    await exec('command', { command: 'badge-chrome' })
    const chromeLog = await until(async () => ((await status())?.logs || []).map((l) => l.text).find((x) => x.startsWith('CHROME ')), 10_000)
    let chromeSeen = null
    try { chromeSeen = chromeLog ? JSON.parse(chromeLog.slice(7)) : null } catch { /* 下面报原文 */ }
    check('15j 拓展的沙箱窗口顶条:没有「安装 / 更新」,换成「怎么加载」',
      !!chromeSeen?.text && /怎么加载|How to load/.test(chromeSeen.text) && !/安装|更新|Install|Update/.test(chromeSeen.text)
      && !chromeSeen.titles.some((x) => /安装到我的 Forsion|Install in my Forsion/.test(x)),
      String(chromeLog))
    // ── 15k / 15l(12-06 第 7 步;15h–15j 是沙箱卡那边的)原插件自己点名的内置包也播种;用户那份的原插件换了版本 → 再 start 重起、重拷 ──
    // 两项各只改一样(15k 只改 requiresPlugins、15l 只改版本),免得一项靠另一项的机制过;各先 start 一次什么都没变的,
    // 必须是就地重载(loads 往上加),再改、再 start 必须是新进程(loads 从 1 数;不靠 pgrep,Windows 上它是空的)
    const BUILTIN = 'forsion-xuan' // 全平台、没有 Space、没有主进程半身的随包内置包
    const addonPlugins = path.join(ADDON_SBX, 'home', 'plugins')
    const pluginsNow = () => fs.existsSync(addonPlugins) ? fs.readdirSync(addonPlugins).filter((n) => !n.startsWith('.')).sort() : []
    const baseManifest = (over) => fs.writeFileSync(path.join(baseDir, 'manifest.json'), JSON.stringify({ id: 'sbx-base', name: 'Sandbox base', version: '1.2.0', apiVersion: 1, main: 'main.js', ...over }))
    const startAddon = async () => { const r = await exec('start', { dir: ADDON }); const s = r.ok ? JSON.parse(r.text) : null; return { r, s } }
    const addonUp = (s) => !!s && s.pluginId === ADDON_ID && s.state === 'running' && !!s.addon?.found
    const before15k = pluginsNow()
    const same15k = await startAddon()
    const rebuilt15k = await (async () => { baseManifest({ requiresPlugins: [BUILTIN] }); return startAddon() })()
    const loaded15k = await until(async () => { const s = await status(); return s && s.logs.some((l) => l.text === 'ADDON_LOADED') && s }, 15_000)
    const after15k = pluginsNow()
    check('15k 原插件 requiresPlugins 点名了随包内置包(目录、版本都没变)→ 再 start 沙箱重起,那个内置包播种进来(没点名时不在)、别的内置包没播;拓展照样起得来',
      JSON.stringify(before15k) === JSON.stringify([BASE_FOLDER]) && addonUp(same15k.s) && same15k.s.loads >= 2
      && addonUp(rebuilt15k.s) && rebuilt15k.s.loads === 1 && !!loaded15k && JSON.stringify(after15k) === JSON.stringify([BASE_FOLDER, BUILTIN].sort())
      && fs.existsSync(path.join(addonPlugins, BUILTIN, 'manifest.json')),
      JSON.stringify({ before15k, after15k, loads: [same15k.s?.loads, rebuilt15k.s?.loads], err: same15k.r.error || rebuilt15k.r.error, addon: rebuilt15k.s?.addon }))
    const same15l = await startAddon()
    // 用户那份升级:商店原地换包,目录名不变、版本和文件变了,依赖不变
    const rebuilt15l = await (async () => {
      baseManifest({ version: '1.3.0', requiresPlugins: [BUILTIN] })
      fs.appendFileSync(path.join(baseDir, 'main.js'), '\n// BASE_V130\n')
      return startAddon()
    })()
    const copied15l = (() => { try { return { v: JSON.parse(fs.readFileSync(path.join(copied, 'manifest.json'), 'utf8')).version, main: fs.readFileSync(path.join(copied, 'main.js'), 'utf8').includes('BASE_V130') } } catch (e) { return { err: String(e) } } })()
    check('15l 用户那份的原插件换了版本 → 再 start 沙箱重起(不是就地重载),拷进去的是新版本;什么都没变时仍是就地重载',
      addonUp(same15l.s) && same15l.s.loads >= 2 && addonUp(rebuilt15l.s) && rebuilt15l.s.loads === 1 && rebuilt15l.s.addon.version === '1.3.0'
      && copied15l.v === '1.3.0' && copied15l.main === true && JSON.stringify(pluginsNow()) === JSON.stringify([BASE_FOLDER, BUILTIN].sort()),
      JSON.stringify({ loads: [same15l.s?.loads, rebuilt15l.s?.loads], addon: rebuilt15l.s?.addon, copied15l, plugins: pluginsNow(), err: same15l.r.error || rebuilt15l.r.error }))
    // 换回普通插件:上一份拷进来的原插件随拓展的沙箱目录留着,但新沙箱不认它;拓展的沙箱进程退掉
    const beforeSwitch = addonPids()
    check('15g 切换前实际找到拓展沙箱进程', beforeSwitch.length > 0, JSON.stringify(beforeSwitch))
    if (!KEEP_ADDON_RUNNING) await exec('start', { dir: PLUGIN })
    if (!KEEP_ADDON_RUNNING) await until(() => addonPids().length === 0, 15_000)
    const afterSwitch = addonPids()
    check('15g 拓展沙箱进程已退出', afterSwitch.length === 0, JSON.stringify({ before: beforeSwitch, after: afterSwitch }))
    if (KEEP_ADDON_RUNNING) {
      return beforeSwitch.some(pid => afterSwitch.includes(pid)) ? 3 : 2
    }
    const back15 = await until(async () => { const s = await status(); return s && s.pluginId === PLUGIN_ID && s.state === 'running' && s.addon === null && s }, 25_000)
    check('15g 换回普通插件:状态 addon = null', !!back15, JSON.stringify({ addon: (await status())?.addon }))
    // 负对照:换回普通插件,右栏卡照旧报视图、给装 / 更新 / 打开那一行,拓展那几行都没了
    const plainRail = await until(async () => { const tx = await win.locator(railSel).first().textContent().catch(() => ''); return /个视图/.test(tx) && /安装到我的 Forsion|更新到我的 Forsion|在我的 Forsion 打开/.test(tx) && tx }, 10_000)
    check('15i 负对照:换回普通插件 → 右栏卡照旧(视图数 + 安装 / 更新 / 打开),没有拓展那几行',
      !!plainRail && !/叠在|造物项目|插件拓展/.test(plainRail), String(plainRail || await win.locator(railSel).first().textContent().catch(() => 'no card')))
    check('8b 关主进程之前,实际找到沙箱子进程', sandboxPids().length > 0)
    await app.close(); app = null
    const orphan = await until(() => sandboxPids().length === 0, 15_000)
    check('8b 关掉用户那份 → 沙箱跟着退,不留孤儿', orphan, JSON.stringify(sandboxPids()))

    check('全程无渲染层异常', errs.length === 0, errs.slice(0, 3).join(' / '))
  } finally {
    if (app) await app.close().catch(() => {})
    try { cleanSandboxProcesses() } finally { stub.close() }
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  return failed.length ? 1 : 0
}
main().then((code) => process.exit(code ?? 0), (e) => { console.error(e); process.exit(1) })
