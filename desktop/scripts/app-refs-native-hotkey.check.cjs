const assert = require('node:assert/strict')
const { execFile, spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')
const { boot, launch, shotDir, sleep } = require('./lib/uiux-electron.cjs')

assert.equal(process.platform, 'win32')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.GITHUB_WORKFLOW, 'probe-app-refs-windows')
assert.equal(process.env.GITHUB_JOB, 'native-appref')
process.env.TANGU_HARNESS_QUIET = '0'

const helperPackage = path.resolve(__dirname, '../node_modules/@forsion/tangu-computer-use')
const helper = path.join(helperPackage, 'prebuilt/windows/windows-bridge.exe')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const helperSha = hash(fs.readFileSync(helper))
const helperVersion = JSON.parse(fs.readFileSync(path.join(helperPackage, 'package.json'), 'utf8')).version
assert.equal(helperVersion, '0.7.10')
process.env.PI_COMPUTER_USE_WINDOWS_HELPER_PATH = helper
const key = hash([process.env.USERDOMAIN || '', os.userInfo().username].join('\\')).slice(0, 8)
const pipe = '\\\\.\\pipe\\tangu-computer-use-recorder-' + key + '-' + helperSha.slice(0, 12)

const run = promisify(execFile)
const ps = (body) => run(path.join(process.env.WINDIR, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
  '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(body, 'utf16le').toString('base64'),
], { windowsHide: true, timeout: 12000 }).then(({ stdout }) => stdout.trim(), (error) => {
  throw new Error(error.stderr?.trim() || 'The native probe failed: ' + error.code)
})

// Same Win32 APIs and right-Control extended bit as the upstream helper probe.
const user32 = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -Name Probe -Namespace QA -MemberDefinition '",
  '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
  '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);',
  '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);',
  '[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();',
  '[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint caller,uint other,bool attach);',
  '[DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);',
  '[StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }',
  '[DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref Point point);',
  '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);',
  '[DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);',
  '[DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);',
  '[DllImport("user32.dll")] public static extern void mouse_event(uint flags,int x,int y,uint data,UIntPtr extra);',
  '[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h,int attribute,out int value,int size);',
  '[DllImport("user32.dll")] public static extern void keybd_event(byte v,byte s,uint f,IntPtr e);',
  "'",
].join('\n') + '\n'
const native = (body) => ps(user32 + body)
const front = () => native('[QA.Probe]::GetForegroundWindow().ToInt64()').then(Number)

function focusedTarget(owner, fixture) {
  return native('[uint32]$id=0; $hwnd=[QA.Probe]::GetForegroundWindow(); [void][QA.Probe]::GetWindowThreadProcessId($hwnd,[ref]$id); @{hwnd=$hwnd.ToInt64();pid=$id} | ConvertTo-Json -Compress')
    .then((raw) => JSON.parse(raw))
    .then(({ hwnd, pid }) => ({ hwnd, app: pid === owner.pid, notepad: hwnd === fixture.hwnd }))
}

function targetGuard(pid, hwnd) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && Number.isSafeInteger(hwnd) && hwnd > 0)
  return [
    '$window=[IntPtr]' + hwnd,
    '$owner=[uint32]0',
    '[void][QA.Probe]::GetWindowThreadProcessId($window,[ref]$owner)',
    'if ($owner -ne ' + pid + ") { throw 'The window no longer belongs to the test process.' }",
  ].join('\n') + '\n'
}

async function activate(pid, hwnd, otherOwnedPid) {
  assert.ok(Number.isSafeInteger(otherOwnedPid) && otherOwnedPid > 0)
  await native(targetGuard(pid, hwnd) + [
    '[void][QA.Probe]::ShowWindow($window,9)',
    '[void][QA.Probe]::SetForegroundWindow($window)',
    'if ([QA.Probe]::GetForegroundWindow() -ne $window) {',
    '  $previous=[uint32]0',
    '  [void][QA.Probe]::GetWindowThreadProcessId([QA.Probe]::GetForegroundWindow(),[ref]$previous)',
    '  if ($previous -ne ' + otherOwnedPid + ") { throw 'Refusing activation keys outside the two test windows.' }",
    '  [QA.Probe]::keybd_event(0x12,0,0,[IntPtr]::Zero)',
    '  [QA.Probe]::keybd_event(0x87,0,0,[IntPtr]::Zero)',
    '  [QA.Probe]::keybd_event(0x87,0,2,[IntPtr]::Zero)',
    '  [QA.Probe]::keybd_event(0x12,0,2,[IntPtr]::Zero)',
    '  [void][QA.Probe]::SetForegroundWindow($window)',
    '}',
    'Start-Sleep -Milliseconds 220',
    "if ([QA.Probe]::GetForegroundWindow() -ne $window) { throw 'The owned window did not receive foreground.' }",
  ].join('\n'))
}

async function pressBoth(pid, hwnd, interruption = '') {
  await native(targetGuard(pid, hwnd) + [
    "if ([QA.Probe]::GetForegroundWindow() -ne $window) { throw 'Refusing keys outside the owned foreground.' }",
    // Chromium derives KeyboardEvent.code from the scan code and extended bit.
    '[QA.Probe]::keybd_event(0xa2,0x1d,0,[IntPtr]::Zero)',
    'try {',
    ...(interruption === 'KeyC' ? [
      '  [QA.Probe]::keybd_event(0x43,0x2e,0,[IntPtr]::Zero)',
      '  [QA.Probe]::keybd_event(0x43,0x2e,2,[IntPtr]::Zero)',
    ] : []),
    ...(interruption === 'ShiftLeft' ? ['  [QA.Probe]::keybd_event(0xa0,0x2a,0,[IntPtr]::Zero)'] : []),
    '  Start-Sleep -Milliseconds 70',
    "  if ([QA.Probe]::GetForegroundWindow() -ne $window) { throw 'Focus changed before the second Control.' }",
    '  [QA.Probe]::keybd_event(0xa3,0x1d,1,[IntPtr]::Zero)',
    '  Start-Sleep -Milliseconds 100',
    '} finally {',
    '  [QA.Probe]::keybd_event(0xa3,0x1d,3,[IntPtr]::Zero)',
    ...(interruption === 'ShiftLeft' ? ['  [QA.Probe]::keybd_event(0xa0,0x2a,2,[IntPtr]::Zero)'] : []),
    '  [QA.Probe]::keybd_event(0xa2,0x1d,2,[IntPtr]::Zero)',
    '}',
  ].join('\n'))
}

async function pressReboundShortcut(pid, hwnd) {
  await native(targetGuard(pid, hwnd) + [
    "if ([QA.Probe]::GetForegroundWindow() -ne $window) { throw 'Refusing keys outside the owned foreground.' }",
    '[QA.Probe]::keybd_event(0xa2,0x1d,0,[IntPtr]::Zero)',
    '[QA.Probe]::keybd_event(0xa4,0x38,0,[IntPtr]::Zero)',
    'try {',
    "  if ([QA.Probe]::GetForegroundWindow() -ne $window) { throw 'Focus changed before F8.' }",
    '  [QA.Probe]::keybd_event(0x77,0x42,0,[IntPtr]::Zero)',
    '  [QA.Probe]::keybd_event(0x77,0x42,2,[IntPtr]::Zero)',
    '} finally {',
    '  [QA.Probe]::keybd_event(0xa4,0x38,2,[IntPtr]::Zero)',
    '  [QA.Probe]::keybd_event(0xa2,0x1d,2,[IntPtr]::Zero)',
    '}',
  ].join('\n'))
}

async function measureActivation(owner, fixture, fixturePid) {
  const raw = await native(targetGuard(owner.pid, owner.hwnd) + [
    '$fixture=[IntPtr]' + fixture.hwnd,
    '$fixturePid=[uint32]0',
    '$fixtureThread=[QA.Probe]::GetWindowThreadProcessId($fixture,[ref]$fixturePid)',
    "if ($fixturePid -ne " + fixturePid + " -or [QA.Probe]::GetForegroundWindow() -ne $fixture) { throw 'Expected the fixture in the foreground.' }",
    '$plain=[QA.Probe]::SetForegroundWindow($window)',
    'Start-Sleep -Milliseconds 100',
    '$plainFront=[QA.Probe]::GetForegroundWindow()',
    '$attached=$false',
    '$raised=$false',
    '$requested=$false',
    'if ($plainFront -eq $fixture) {',
    '  $thread=[QA.Probe]::GetCurrentThreadId()',
    '  $attached=[QA.Probe]::AttachThreadInput($thread,$fixtureThread,$true)',
    '  if ($attached) {',
    '    try {',
    '      if ([QA.Probe]::GetForegroundWindow() -eq $fixture) {',
    '        $raised=[QA.Probe]::BringWindowToTop($window)',
    '        $requested=[QA.Probe]::SetForegroundWindow($window)',
    '      }',
    '    } finally { [void][QA.Probe]::AttachThreadInput($thread,$fixtureThread,$false) }',
    '  }',
    '}',
    'Start-Sleep -Milliseconds 100',
    '@{plainApi=$plain;plainForeground=$plainFront.ToInt64();attached=$attached;raised=$raised;requested=$requested;finalForeground=[QA.Probe]::GetForegroundWindow().ToInt64();target=$window.ToInt64();source=$fixture.ToInt64()} | ConvertTo-Json -Compress',
  ].join('\n'))
  return JSON.parse(raw)
}

async function virtualDesktopChord(pid, hwnd, key, scan, extended = false) {
  const flags = Number(extended)
  await native(targetGuard(pid, hwnd) + [
    "if ([QA.Probe]::GetForegroundWindow() -ne $window) { throw 'Refusing keys outside the owned foreground.' }",
    '[QA.Probe]::keybd_event(0x5b,0x5b,1,[IntPtr]::Zero)',
    '[QA.Probe]::keybd_event(0xa2,0x1d,0,[IntPtr]::Zero)',
    'try {',
    '  [QA.Probe]::keybd_event(' + key + ',' + scan + ',' + flags + ',[IntPtr]::Zero)',
    '  [QA.Probe]::keybd_event(' + key + ',' + scan + ',' + (flags + 2) + ',[IntPtr]::Zero)',
    '} finally {',
    '  [QA.Probe]::keybd_event(0xa2,0x1d,2,[IntPtr]::Zero)',
    '  [QA.Probe]::keybd_event(0x5b,0x5b,3,[IntPtr]::Zero)',
    '}',
  ].join('\n'))
}

async function cloaking(pid, hwnd) {
  const raw = await native(targetGuard(pid, hwnd) + [
    '$value=[int]0',
    "if ([QA.Probe]::DwmGetWindowAttribute($window,14,[ref]$value,4) -ne 0) { throw 'Unable to read native DWM cloaking.' }",
    '$value',
  ].join('\n'))
  return Number(raw)
}

async function clickFixture(pid, hwnd) {
  await native(targetGuard(pid, hwnd) + [
    '$point=New-Object QA.Probe+Point; $point.x=110; $point.y=90',
    "if (![QA.Probe]::ClientToScreen($window,[ref]$point) -or ![QA.Probe]::SetCursorPos($point.x,$point.y)) { throw 'Fixture point unavailable' }",
    "if ([QA.Probe]::GetAncestor([QA.Probe]::WindowFromPoint($point),2) -ne $window) { throw 'The menu or desktop covers the owned fixture' }",
    '[QA.Probe]::mouse_event(2,0,0,0,[UIntPtr]::Zero)',
    '[QA.Probe]::mouse_event(4,0,0,0,[UIntPtr]::Zero)',
  ].join('\n'))
}

async function compileReferenceFixture() {
  // A test-owned GUI executable keeps the HWND and PID stable across runner
  // images. Recent Windows updates can redirect Notepad.exe to another process.
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'forsion-appref-fixture-'))
  const exe = path.join(dir, 'ForsionQAReference.exe')
  await ps([
    "$ErrorActionPreference='Stop'",
    "Add-Type -ReferencedAssemblies System,System.Drawing,System.Windows.Forms -OutputType WindowsApplication -OutputAssembly '" + exe.replaceAll("'", "''") + "' -TypeDefinition @'",
    'using System;',
    'using System.Windows.Forms;',
    'public static class ReferenceFixture {',
    '  [STAThread] public static void Main(string[] args) {',
    '    Application.EnableVisualStyles();',
    '    using (var form = new Form { Text = args[0], Width = 480, Height = 300 }) {',
    '      form.Controls.Add(new TextBox { Multiline = true, Dock = DockStyle.Fill, Text = "Forsion QA app reference" });',
    '      Application.Run(form);',
    '    }',
    '  }',
    '}',
    "'@",
  ].join('\n'))
  return exe
}

async function startReferenceFixture(exe) {
  const title = 'Forsion QA App Reference ' + randomUUID().slice(0, 8)
  const child = spawn(exe, [title], { stdio: 'ignore', windowsHide: false })
  try {
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
    const hwnd = await until(
      () => ps("$process=Get-Process -Id " + child.pid + " -ErrorAction SilentlyContinue; if ($process) { $process.MainWindowHandle.ToInt64() }").then(Number),
      Boolean, 'The owned reference fixture must have a native HWND')
    return { child, pid: child.pid, hwnd, title }
  } catch (error) {
    if (child.pid) child.kill()
    throw error
  }
}

async function measureVirtualDesktop(win, owner, primaryFixture, exe) {
  await activate(owner.pid, owner.hwnd, primaryFixture.pid)
  assert.equal(await cloaking(owner.pid, owner.hwnd), 0)
  await virtualDesktopChord(owner.pid, owner.hwnd, 0x44, 0x20)
  await until(() => cloaking(owner.pid, owner.hwnd), (value) => value === 2,
    'The Windows shell must switch to a separate virtual desktop and cloak Forsion', 10000)
  const doc = await startReferenceFixture(exe)
  try {
    assert.equal(await cloaking(doc.pid, doc.hwnd), 0)
    if (await front() !== doc.hwnd) await clickFixture(doc.pid, doc.hwnd)
    await until(front, (hwnd) => hwnd === doc.hwnd, 'The newly launched test fixture needs the foreground')
    const reference = await win.evaluate(async (title) => {
      const { windows } = await window.tangu.appRefs.list()
      const target = windows.find((entry) => entry.title === title)
      return target && { kind: 'window', name: target.title, id: target.id }
    }, doc.title)
    assert.ok(reference)
    await virtualDesktopChord(doc.pid, doc.hwnd, 0x25, 0x4b, true)
    await until(() => cloaking(doc.pid, doc.hwnd), (value) => value === 2,
      'The reference fixture must be cloaked on the second desktop after switching back')
    assert.equal(await cloaking(owner.pid, owner.hwnd), 0)
    await activate(owner.pid, owner.hwnd, primaryFixture.pid)
    const [status] = await win.evaluate((ref) => window.tangu.appRefs.status([ref]), reference)
    const result = await win.evaluate((ref) => window.tangu.appRefs.open(ref), reference)
    const foreground = await front()
    const targetCloaking = await cloaking(doc.pid, doc.hwnd)
    const report = { status: status?.state, result, activated: foreground === doc.hwnd, targetCloaking }
    console.log(JSON.stringify({ scenario: 'virtual-desktop-observed', ...report }))
    if (foreground === doc.hwnd) await virtualDesktopChord(doc.pid, doc.hwnd, 0x73, 0x3e)
    assert.equal(status?.state, 'live')
    assert.deepEqual(result, { ok: true, landed: 'window' })
    assert.equal(report.activated, true)
    assert.equal(report.targetCloaking, 0)
    return report
  } finally {
    doc.child.kill()
  }
}

function diagnostics() {
  return new Promise((resolve) => {
    const socket = net.createConnection(pipe)
    let buffer = ''
    const finish = (value) => { socket.destroy(); resolve(value) }
    socket.setEncoding('utf8').setTimeout(1400)
    socket.on('connect', () => socket.write('{"id":"qa25","cmd":"diagnostics"}\n'))
    socket.on('timeout', () => finish(null))
    socket.on('error', () => finish(null))
    socket.on('data', (chunk) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline >= 0) finish(JSON.parse(buffer.slice(0, newline)).result || null)
    })
  })
}

async function until(read, expected, what, timeout = 14000, interval = 130) {
  const end = Date.now() + timeout
  let observation
  do {
    observation = await read()
    if (expected(observation)) return observation
    await sleep(interval)
  } while (Date.now() < end)
  throw new Error(what + ': ' + JSON.stringify(observation))
}

async function main() {
  const output = shotDir('windows-appref-native')
  const ctx = await launch({ tag: 'appref-native', overrideHome: true })
  let fixture
  try {
    const { app, win } = ctx
    await boot(app, win, { space: 'tangu', width: 820, height: 620 })
    const textarea = win.locator('.t2-chat-view:visible .t2c-ta').first()
    await textarea.click()
    const owner = await app.evaluate(({ BrowserWindow }, url) => {
      const matches = BrowserWindow.getAllWindows().filter((window) =>
        !window.isDestroyed() && window.isVisible() && !window.getParentWindow() && window.webContents.getURL() === url)
      if (matches.length !== 1) throw new Error('Expected exactly one owned main window for the loaded app URL')
      return { pid: process.pid, hwnd: Number(matches[0].getNativeWindowHandle().readBigUInt64LE()) }
    }, win.url())
    await win.evaluate(() => {
      window.__qa25 = { events: [], global: [], keys: [], trace: [] }
      const observeKey = (event) => {
        if (!['ControlLeft', 'ControlRight', 'KeyC', 'ShiftLeft'].includes(event.code)) return
        const data = { type: event.type, code: event.code, location: event.location, trusted: event.isTrusted,
          ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey, repeat: event.repeat,
          focused: document.hasFocus(), consumed: false }
        window.__qa25.keys.push(data)
        setTimeout(() => { data.consumed = event.defaultPrevented }, 0)
      }
      window.addEventListener('keydown', observeKey, true)
      window.addEventListener('keyup', observeKey, true)
      document.addEventListener('forsion:appref-add', (event) => window.__qa25.events.push(event.detail.ref), true)
      window.tangu.appRefs.onHotkey((ref) => window.__qa25.global.push(ref))
    })
    const read = () => win.evaluate(() => window.__qa25)
    const subscriber = await until(diagnostics, (d) => d?.hotkeySubscribers === 1, 'The product must subscribe to the locked real helper')
    console.log(JSON.stringify({ helperVersion, helperSha, subscribers: subscriber.hotkeySubscribers, owner }))

    const fixtureExe = await compileReferenceFixture()
    fixture = await startReferenceFixture(fixtureExe)
    const chip = win.locator('.t2c-card .attach-chip[data-ref-kind="window"]').first()
    const failures = []
    const scenario = async (name, runScenario) => {
      await win.evaluate(() => { window.__qa25 = { events: [], global: [], keys: [], trace: [] } })
      try {
        console.log(JSON.stringify({ scenario: name, ...await runScenario() }))
      } catch (error) {
        failures.push(name)
        console.error(JSON.stringify({ scenario: name, error: error.message, ...await read() }))
      }
    }
    const isFixture = (ref) => ref?.kind === 'window' && ref.name === fixture.title
    await scenario('forsion-foreground', async () => {
      await activate(fixture.pid, fixture.hwnd, owner.pid)
      await activate(owner.pid, owner.hwnd, fixture.pid)
      await textarea.focus()
      const previous = await win.evaluate(() => window.tangu.appRefs.frontmost())
      console.log(JSON.stringify({ scenario: 'forsion-foreground-before-keys', expectedPrevious: fixture.title, previous }))
      await pressBoth(owner.pid, owner.hwnd)
      await until(read, (result) => result.keys.filter((key) => key.type === 'keydown').length >= 2, 'The renderer must receive both native Ctrl keydowns')
      const keys = (await read()).keys.filter((key) => key.type === 'keydown')
      assert.deepEqual(keys.map(({ code }) => code), ['ControlLeft', 'ControlRight'])
      assert.ok(keys.every(({ trusted, focused }) => trusted && focused))
      await until(read, (result) => result.events.length >= 1, 'Focused Forsion must insert the previous window')
      await sleep(500)
      const local = await read()
      assert.equal(local.events.length, 1)
      assert.equal(local.global.length, 0)
      assert.ok(isFixture(local.events[0]))
      assert.equal(await front(), owner.hwnd)
      await chip.screenshot({ path: path.join(output, 'focused-forsion.png') })
      return { foregroundHwnd: owner.hwnd, previousHwnd: fixture.hwnd, ...local }
    })
    await scenario('external-fixture-foreground', async () => {
      await activate(fixture.pid, fixture.hwnd, owner.pid)
      await pressBoth(fixture.pid, fixture.hwnd)
      await until(read, (result) => result.events.length >= 1 && result.global.length >= 1, 'External-focus shortcut must reach the actual product input')
      await sleep(500)
      const global = await read()
      assert.equal(global.events.length, 1)
      assert.equal(global.global.length, 1)
      assert.deepEqual(global.global[0], global.events[0])
      assert.ok(isFixture(global.events[0]))
      await chip.screenshot({ path: path.join(output, 'external-foreground.png') })
      const foreground = await focusedTarget(owner, fixture)
      return { sourceHwnd: fixture.hwnd, expectedHwnd: owner.hwnd, foreground, ...global }
    })
    for (const interruption of ['KeyC', 'ShiftLeft']) {
      await scenario('forsion-foreground-interrupted-' + interruption, async () => {
        await activate(owner.pid, owner.hwnd, fixture.pid)
        await textarea.focus()
        await pressBoth(owner.pid, owner.hwnd, interruption)
        await sleep(500)
        const local = await read()
        const keys = local.keys.filter((key) => key.type === 'keydown')
        assert.deepEqual(keys.map(({ code }) => code), ['ControlLeft', interruption, 'ControlRight'])
        assert.ok(keys.every(({ trusted, focused }) => trusted && focused))
        assert.deepEqual(local.events, [])
        assert.deepEqual(local.global, [])
        return local
      })
    }
    await scenario('helper-exits-after-unbind', async () => {
      const processIds = () => ps("Get-Process -Name 'windows-bridge-" + helperSha.slice(0, 12)
        + "' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id; exit 0")
      const before = await processIds()
      assert.match(before, /^[0-9]+$/)
      await win.evaluate(() => window.tangu.appRefs.setGlobalHotkey(''))
      const updated = await until(diagnostics, (result) => result?.hotkeySubscribers === 0, 'The product must close its hotkey subscription')
      const started = Date.now()
      await until(processIds, (ids) => !ids, 'The unsubscribed helper must exit', 85_000, 1_000)
      return { helperPid: Number(before), subscribers: updated.hotkeySubscribers, idleMs: Date.now() - started }
    })
    await scenario('rebound-shortcut-from-external-fixture', async () => {
      await win.evaluate(() => window.tangu.appRefs.setGlobalHotkey('mod+alt+f8'))
      await activate(fixture.pid, fixture.hwnd, owner.pid)
      await until(() => app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Alt+F8')),
        Boolean, 'The rebound shortcut must register through Electron')
      await pressReboundShortcut(fixture.pid, fixture.hwnd)
      const delivery = await until(read, (result) => result.events.length > 0, 'The native registered shortcut must deliver an app reference')
      assert.equal(delivery.events.length, 1)
      assert.ok(isFixture(delivery.events[0]))
      return { foreground: await focusedTarget(owner, fixture), events: delivery.events }
    })
    await scenario('guarded-native-activation', async () => {
      await activate(fixture.pid, fixture.hwnd, owner.pid)
      return measureActivation(owner, fixture, fixture.pid)
    })
    await scenario('open-referenced-window-from-other-virtual-desktop',
      () => measureVirtualDesktop(win, owner, fixture, fixtureExe))
    assert.deepEqual(failures, [], 'Native product Ctrl-pair routes failed')
    console.log('8 native product, foreground, and virtual desktop scenarios ran')
  } finally {
    if (fixture) fixture.child.kill()
    await ctx.close()
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
