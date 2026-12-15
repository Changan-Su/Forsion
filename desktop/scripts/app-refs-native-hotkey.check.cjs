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
assert.equal(process.env.GITHUB_JOB, 'app-refs')
assert.equal(process.env.GITHUB_REF_NAME, 'codex/qa-25-real-helper-892b1339')
process.env.TANGU_HARNESS_QUIET = '0'

const helperPackage = path.resolve(__dirname, '../node_modules/@forsion/tangu-computer-use')
const helper = path.join(helperPackage, 'prebuilt/windows/windows-bridge.exe')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const helperSha = hash(fs.readFileSync(helper))
const helperVersion = JSON.parse(fs.readFileSync(path.join(helperPackage, 'package.json'), 'utf8')).version
assert.equal(helperVersion, '0.7.10')
assert.equal(helperSha, 'a70088aa5221cc352fe19ee7efe82b7221747450f08d7d5c075c9885d46aa2d7')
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
  '[DllImport("user32.dll")] public static extern void keybd_event(byte v,byte s,uint f,IntPtr e);',
  "'",
].join('\n') + '\n'
const native = (body) => ps(user32 + body)
const front = () => native('[QA.Probe]::GetForegroundWindow().ToInt64()').then(Number)

function focusedTarget(owner, fixture) {
  return native('[uint32]$id=0; $hwnd=[QA.Probe]::GetForegroundWindow(); [void][QA.Probe]::GetWindowThreadProcessId($hwnd,[ref]$id); @{hwnd=$hwnd.ToInt64();pid=$id} | ConvertTo-Json -Compress')
    .then((raw) => JSON.parse(raw))
    .then(({ hwnd, pid }) => ({ hwnd, pid, app: hwnd === owner.hwnd && pid === owner.pid, source: hwnd === fixture.hwnd && pid === fixture.pid }))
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

async function main() {
  const output = shotDir('windows-appref-native')
  const ctx = await launch({ tag: 'appref-native', overrideHome: true })
  let fixture
  let fixtureExe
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

    fixtureExe = await compileReferenceFixture()
    fixture = await startReferenceFixture(fixtureExe)
    await native(targetGuard(fixture.pid, fixture.hwnd))
    const expectedId = path.basename(fixtureExe).toLowerCase()
    const expected = await until(() => win.evaluate(async ({ id, title }) => {
      const { windows } = await window.tangu.appRefs.list()
      return windows.find((window) => window.id === id && window.title === title) ?? null
    }, { id: expectedId, title: fixture.title }), Boolean, 'The product must list the unique owned source title and executable')
    console.log(JSON.stringify({ input: 'Win32 keybd_event, synthesized runner input', expected: { pid: fixture.pid, hwnd: fixture.hwnd, id: expected.id, title: fixture.title } }))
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
    const isFixture = (ref) => ref?.kind === 'window' && ref.name === fixture.title && ref.id === expected.id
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
    await scenario('fixture-foreground', async () => {
      await activate(fixture.pid, fixture.hwnd, owner.pid)
      await pressBoth(fixture.pid, fixture.hwnd)
      await until(read, (result) => result.events.length >= 1 && result.global.length >= 1, 'External-focus shortcut must reach the actual product input')
      await sleep(500)
      const global = await read()
      assert.equal(global.events.length, 1)
      assert.equal(global.global.length, 1)
      assert.deepEqual(global.global[0], global.events[0])
      assert.ok(isFixture(global.events[0]))
      const foreground = await focusedTarget(owner, fixture)
      console.log(JSON.stringify({ scenario: 'fixture-foreground-win32-readback', sourceHwnd: fixture.hwnd, expectedHwnd: owner.hwnd, foreground, ...global }))
      await chip.screenshot({ path: path.join(output, 'external-foreground.png') })
      assert.ok(foreground.app, 'Unique reference was delivered but the exact Forsion HWND did not become foreground')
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
    for (const interruption of ['KeyC', 'ShiftLeft']) {
      await scenario('fixture-foreground-interrupted-' + interruption, async () => {
        await activate(fixture.pid, fixture.hwnd, owner.pid)
        await pressBoth(fixture.pid, fixture.hwnd, interruption)
        await sleep(1550)
        const local = await read()
        const foreground = await focusedTarget(owner, fixture)
        assert.deepEqual(local.events, [])
        assert.deepEqual(local.global, [])
        assert.ok(foreground.source)
        return { ...local, foreground }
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
    assert.deepEqual(failures, [], 'Native product Ctrl-pair routes failed')
    console.log('7/7 product Ctrl-pair and helper lifecycle scenarios passed with synthesized Win32 keys')
  } finally {
    if (fixture?.child.exitCode === null) {
      const exited = new Promise((resolve) => fixture.child.once('exit', resolve))
      fixture.child.kill()
      await Promise.race([exited, sleep(1000)])
    }
    await ctx.close()
    if (fixtureExe) {
      fs.rmSync(path.dirname(fixtureExe), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
