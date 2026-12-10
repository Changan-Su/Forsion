/**
 * 全局语音输入(听写)的真 Electron 台架 —— macOS。先 `npx electron-vite build`,再 `npm run e2e:dictation`。
 *
 * 覆盖:官方插件缺省关 → 打开即注册全局快捷键 / 换键 / 关掉即撤;胶囊(桌面作用域浮层)出现时不抢焦点(Forsion 自己的窗口保持聚焦、
 * 别的应用在前台时前台不变 —— 用系统的前台应用读数核,不是看 Electron 自己的说法);说话 → 实时转写 → 写进 Forsion 自己的输入框;
 * 密码框拒绝 + 复制;写进别的应用(Finder 在前台)走 JXA 的整条剪贴板事务:快照 → 写 → 还原,目标换了就不写、留复制;Esc 只在有胶囊时注册。
 *
 * 不碰用户的东西:剪贴板操作走私有命名剪贴板(FORSION_DICTATION_PASTEBOARD),驱动在私有剪贴板上绝不发 ⌘V;全局快捷键由台架直接调控制器
 * (FORSION_E2E_DICTATION 挂出来的 toggle,即快捷键回调本身),不合成系统按键;麦克风换成合成音;转写是本地假服务。
 * 结束时把台架开始前的前台应用切回去。真 ⌘V 与真点胶囊(系统级点击不激活 Forsion)这两下要辅助功能授权,台架不做,见 gui-verify 的
 * computer use 那一轮。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { execFile, execFileSync } = require('node:child_process')
const { promisify } = require('node:util')
const { WebSocketServer } = require('ws')
const { boot, launch, shotDir, sleep } = require('./lib/uiux-electron.cjs')

const winNative = process.platform === 'win32' && process.env.FORSION_DICTATION_NATIVE_PROBE === '1'
if (winNative) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true')
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(process.env.GITHUB_WORKFLOW, 'probe-windows-plugin-desktop')
  assert.equal(process.env.GITHUB_JOB, 'native-plugin')
}
if (process.platform !== 'darwin' && !winNative) { console.log('SKIP: run Windows native dictation only in the hosted CI probe'); process.exit(0) }

const BOARD = `com.forsion.dictation.e2e.${process.pid}`
process.env.FORSION_E2E_DICTATION = '1'
if (!winNative) process.env.FORSION_DICTATION_PASTEBOARD = BOARD

const jxa = (body) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); ${body}`], { encoding: 'utf8' }).trim()
const frontPid = () => Number(jxa('Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier)'))
const activatePid = (pid) => jxa(`var a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)}); a.isNil() ? 'gone' : String(a.activateWithOptions(2))`)
const finderPid = () => Number(jxa(`var l = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.apple.finder'); Number(l.count) ? Number(l.objectAtIndex(0).processIdentifier) : 0`))
const board = (body) => jxa(`var pb = $.NSPasteboard.pasteboardWithName($(${JSON.stringify(BOARD)})); ${body}`)
const seedBoard = () => board(`pb.clearContents
  var a = $.NSPasteboardItem.alloc.init; a.setStringForType($('user clipboard'), $.NSPasteboardTypeString)
  a.setDataForType($('rich').dataUsingEncoding($.NSUTF8StringEncoding), $('com.forsion.e2e.rich'))
  var arr = $.NSMutableArray.alloc.init; arr.addObject(a); pb.writeObjects(arr); ''`)
const readBoard = () => JSON.parse(board(`var out = [], items = pb.pasteboardItems, n = Number(items.count)
  for (var i = 0; i < n; i++) { var it = items.objectAtIndex(i), ts = it.types, m = Number(ts.count), o = {}
    for (var j = 0; j < m; j++) { var t = ts.objectAtIndex(j); o[ObjC.unwrap(t)] = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(it.dataForType(t), $.NSUTF8StringEncoding)) }
    out.push(o) }
  JSON.stringify(out)`))

async function until(fn, what, timeout = 8000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    last = await fn()
    if (last) return last
    await sleep(60)
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`)
}

async function prepareSyntheticCapsule(app) {
  const capsule = await until(() => app.windows().find((page) => page.url().includes('dictation.html')), 'capsule page')
  await capsule.waitForLoadState('domcontentloaded')
  await capsule.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ac = new AudioContext()
      const dst = ac.createMediaStreamDestination()
      const osc = ac.createOscillator()
      osc.connect(dst)
      osc.start()
      await ac.resume()
      dst.stream.getAudioTracks()[0].stop = () => { void ac.close() }
      return dst.stream
    }
  })
  return capsule
}

async function verifyWindows({ app, win, capsule, electronPid, state, registered, ctl, capsuleInfo, shots, ok }) {
  const run = promisify(execFile)
  const ps = (...args) => run(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-STA', ...args,
  ], { windowsHide: true, timeout: 20000 }).then(({ stdout }) => stdout.trim())
  const native = (action, ...args) => ps('-File', path.join(__dirname, 'lib/mini-native-input.ps1'), '-Action', action, ...args)
  const workers = async () => (await ps('-Command', `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${electronPid} AND Name="powershell.exe"' | Where-Object { $_.CommandLine -match '\\s-STA\\s' -and $_.CommandLine -match '\\s-EncodedCommand\\s' } | Select-Object -ExpandProperty ProcessId`))
    .split(/\s+/).filter(Boolean).map(Number)
  const worker = async () => {
    const rows = await workers()
    assert.ok(rows.length <= 1, 'the app must own only one dictation PowerShell helper')
    return rows[0] || 0
  }
  const pluginEnabled = async (enabled) => {
    await win.evaluate((turnOn) => {
      const key = 'amadeus.plugins.disabled'
      const entries = JSON.parse(localStorage.getItem(key) || '[]').filter(id => id !== 'voice-input')
      localStorage.setItem(key, JSON.stringify(turnOn ? entries : [...entries, 'voice-input']))
    }, enabled)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30000 })
    await until(async () => (await state()).enabled === enabled, `plugin enabled state ${enabled}`)
  }
  const fixture = JSON.parse(await native('fixture'))
  const ownedWindow = ['-Window', fixture.hwnd, '-OwnerPid', String(fixture.pid)]
  const front = async () => (await native('foreground', '-Window', fixture.hwnd)) === 'True'
  const activate = () => native('activate', '-Window', fixture.hwnd)
  const key = (name) => native(name, ...ownedWindow)
  const clickPrimary = async (shown, foreground, holdShiftMs = 0) => {
    const button = await capsule.locator('.dcap-primary').boundingBox()
    assert.ok(button, 'the actual capsule primary control must be painted')
    await native('dictation-click', '-Window', shown.hwnd, '-OwnerPid', String(electronPid),
      '-ForegroundWindow', foreground, '-HoldShiftMs', String(holdShiftMs),
      '-X', String(Math.round(button.x + button.width / 2)), '-Y', String(Math.round(button.y + button.height / 2)))
  }
  const waitPreview = () => capsule.waitForFunction(() => /今天/.test(document.querySelector('.dcap-line')?.textContent || ''), null, { timeout: 8000 })
  const readClip = () => app.evaluate(({ clipboard }) => clipboard.readText())
  const begin = async (scenario) => {
    await activate()
    assert.ok(await front(), 'Notepad should have the actual Windows foreground HWND')
    const before = await ctl('state')
    const ownsShortcut = await registered('Alt+Shift+Space')
    assert.equal(ownsShortcut, true, JSON.stringify({ scenario, before, ownsShortcut }))
    const keyTime = Number(await key('dictation-hotkey'))
    assert.ok(keyTime > 0)
    let after
    let shown
    try {
      shown = await until(async () => {
        after = await ctl('state')
        if (after.phase === 'failed') throw new Error('Dictation entered its failure state after the key')
        return after.phase === 'listening' && await capsuleInfo()
      }, 'capsule from native Alt+Shift+Space')
    } catch (error) {
      console.log(JSON.stringify({ event: 'windows-hotkey-attempt', scenario, before, after, ownsShortcut, keyTime, capsule: await capsuleInfo(), foregroundIsNotepad: await front() }))
      throw error
    }
    assert.equal(shown.visible, true)
    assert.equal(shown.focusable, false)
    assert.equal(shown.focused, false)
    assert.equal(shown.onTop, true)
    assert.equal(shown.focusedWindowIsCapsule, false)
    assert.ok(Math.abs(shown.bounds.x + shown.bounds.width / 2 - shown.workArea.x - shown.workArea.width / 2) <= 1)
    assert.equal(shown.workArea.y + shown.workArea.height - shown.bounds.y - shown.bounds.height, 20)
    const elapsed = Date.now() - keyTime
    console.log(JSON.stringify({ event: 'windows-capsule', scenario, elapsedMs: elapsed, show: shown }))
    assert.ok(elapsed <= 1000, `native hotkey to observable capsule should be <=1s, got ${elapsed} ms`)
    assert.equal(await front(), true)
    assert.deepEqual(await ctl('currentTarget'), { kind: 'external', pid: fixture.pid, window: Number(fixture.hwnd) })
    assert.equal(await registered('Escape'), true)
    return shown
  }
  try {
    assert.equal(await native('dictation-text', ...ownedWindow), '')
    assert.equal(await registered('Alt+Shift+Space'), true)
    const workerPid = await until(worker, 'PowerShell STA child')
    const shown = await begin('first-shortcut')
    ok('native Alt+Shift+Space reaches the Electron global shortcut and opens the bottom-center capsule without stealing Notepad foreground')
    await waitPreview()
    await capsule.screenshot({ path: path.join(shots, 'windows-capsule-listening.png') })
    await clickPrimary(shown, fixture.hwnd)
    const result = await until(async () => {
      const value = await ctl('state')
      return ['done', 'failed', 'idle'].includes(value.phase) && value
    }, 'native Finish action completes a real Windows insertion', 20000)
    assert.notEqual(result.phase, 'failed', JSON.stringify(result))
    assert.equal(await front(), true)
    assert.equal(await native('dictation-text', ...ownedWindow), '今天讨论了三件事。')
    assert.equal(await worker(), workerPid)
    await until(async () => (await ctl('state')).phase === 'idle', 'capsule closes after insertion')
    ok('physical Finish click preserves native foreground and the Windows worker pastes the transcript into actual Notepad')

    await begin('escape')
    await key('dictation-escape')
    await until(async () => !(await capsuleInfo()).visible, 'native Escape hides the capsule')
    assert.equal(await registered('Escape'), false)
    assert.equal(await front(), true)
    ok('native Escape cancels and the global Escape registration is removed')

    if (process.env.FORSION_WIN_DICTATION_REFUSALS === '1') {
      const transcript = '今天讨论了三件事。'
      await app.evaluate(({ clipboard }) => clipboard.writeText('fixture clipboard before refusing'))
      const heldCapsule = await begin('hold-shift')
      await waitPreview()
      await clickPrimary(heldCapsule, fixture.hwnd, 6000)
      const held = await until(async () => {
        const now = await ctl('state')
        return ['failed', 'done'].includes(now.phase) && now
      }, 'dictation finishes or refuses after the held key is released')
      assert.equal(held.failure, 'still-typing', JSON.stringify(held))
      assert.equal(held.text, transcript)
      assert.equal(await native('dictation-text', ...ownedWindow), transcript, 'the first document must still contain one insertion')
      assert.equal(await readClip(), 'fixture clipboard before refusing')
      assert.equal(await front(), true)
      await capsule.screenshot({ path: path.join(shots, 'windows-shift-held-refusal.png') })
      await clickPrimary(heldCapsule, fixture.hwnd)
      assert.equal(await readClip(), transcript)
      assert.equal(await front(), true)
      ok('actual Shift held for six seconds produces still-typing without pasting or replacing the clipboard; the physical Copy click preserves focus')

      const replacement = JSON.parse(await native('fixture'))
      try {
        assert.notEqual(replacement.pid, fixture.pid)
        await until(async () => (await ctl('state')).phase === 'idle', 'first refusal dismissed')
        await app.evaluate(({ clipboard }) => clipboard.writeText('fixture clipboard before switching'))
        const laterCapsule = await begin('target-switch')
        await waitPreview()
        await native('dictation-activate-secondary', '-Window', replacement.hwnd, '-OwnerPid', String(replacement.pid), '-ForegroundWindow', fixture.hwnd)
        console.log(JSON.stringify({ event: 'windows-target-foreground', before: fixture, after: replacement }))
        await native('dictation-hotkey', '-Window', replacement.hwnd, '-OwnerPid', String(replacement.pid))
        const changed = await until(async () => {
          const now = await ctl('state')
          return now.phase === 'failed' && now
        }, 'real Windows focus changed before global Finish')
        assert.equal(changed.failure, 'target-changed', JSON.stringify(changed))
        assert.equal(changed.text, transcript)
        assert.equal(await readClip(), 'fixture clipboard before switching')
        assert.equal(await native('dictation-text', '-Window', replacement.hwnd, '-OwnerPid', String(replacement.pid)), '')
        assert.equal(await native('foreground', '-Window', replacement.hwnd), 'True')
        await capsule.screenshot({ path: path.join(shots, 'windows-target-switch-refusal.png') })
        await clickPrimary(laterCapsule, replacement.hwnd)
        assert.equal(await readClip(), transcript)
        assert.equal(await native('foreground', '-Window', replacement.hwnd), 'True')
        ok('finishing with real focus in a second Notepad refuses the write and leaves Copy without taking foreground')
      } finally {
        try { process.kill(replacement.pid) } catch { /* already closed */ }
      }
      return
    }

    await pluginEnabled(false)
    assert.equal(await registered('Alt+Shift+Space'), false)
    assert.equal(await capsuleInfo(), null)
    assert.equal(await worker(), workerPid)
    const disabledAt = Date.now()
    await until(async () => !(await worker()), '120 second idle exit of the app-owned PowerShell helper', 140000)
    const idleMs = Date.now() - disabledAt
    assert.ok(idleMs >= 105000, `worker exited too early: ${idleMs} ms after observing disablement`)
    console.log(JSON.stringify({ event: 'windows-worker-exited', workerPid, idleMs }))
    await pluginEnabled(true)
    const replacement = await until(worker, 'replacement PowerShell helper')
    assert.notEqual(replacement, workerPid)
    assert.equal(capsule.isClosed(), true, 'disabling the plugin destroyed the old capsule')
    const newCapsule = await prepareSyntheticCapsule(app)
    assert.notEqual(newCapsule, capsule, 'new capsule needs its own synthetic microphone')
    console.log(JSON.stringify({ event: 'windows-worker-recreated', workerPid, replacement }))
    await begin('after-worker-restart')
    await newCapsule.waitForFunction(() => /今天/.test(document.querySelector('.dcap-line')?.textContent || ''), null, { timeout: 8000 })
    await newCapsule.screenshot({ path: path.join(shots, 'windows-capsule-after-worker-restart.png') })
    await key('dictation-escape')
    console.log(JSON.stringify({ event: 'windows-worker-restarted', workerPid, replacement, idleMs }))
    ok('disabling releases the hotkey, the original Windows worker exits on idle, and enabling starts a different ready worker')
  } finally {
    try { process.kill(fixture.pid) } catch { /* already closed */ }
  }
}

async function main() {
  // 假的 Forsion 实时转写(同 voice-input.e2e 的协议):每段音频回一点中间结果,finish 时回定稿。
  let sessions = 0
  const server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end('{}') })
  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/api/brain/realtime?mode=transcription&') || req.headers.authorization !== 'Bearer dictation-fixture') {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      sessions++
      const send = (type, fields = {}) => ws.send(JSON.stringify({ type, ...fields }))
      let frames = 0
      send('dictation.supported')
      send('session.updated')
      ws.on('message', (data, binary) => {
        if (binary) {
          if (++frames === 2) send('conversation.item.input_audio_transcription.text', { item_id: 'one', text: '今天', stash: '讨论的' })
          return
        }
        if (String(data) !== 'finish') return
        send('conversation.item.input_audio_transcription.completed', { item_id: 'one', transcript: '今天讨论了三件事。' })
        send('session.finished')
      })
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const cloudUrl = `http://127.0.0.1:${server.address().port}`
  const userFront = winNative ? 0 : frontPid()
  const shots = shotDir('dictation')
  let ctx
  let passed = 0
  const ok = (name) => { passed++; console.log(`PASS ${name}`) }
  try {
    ctx = await launch({
      tag: 'dictation-e2e', overrideHome: true,
      beforeLaunch: ({ home }) => fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl, token: 'dictation-fixture' })),
    })
    const { app, win } = ctx
    await boot(app, win, { space: 'tangu', width: 1150, height: 750 })
    const electronPid = await app.evaluate(() => process.pid)
    const state = () => win.evaluate(() => window.tangu.dictation.state())
    const registered = (accel) => app.evaluate(({ globalShortcut }, a) => globalShortcut.isRegistered(a), accel)
    const ctl = (method, ...args) => app.evaluate((_e, a) => globalThis.__forsionDictation.controller[a.method](...a.args), { method, args })
    const phase = async () => (await ctl('state')).phase
    const capsuleInfo = () => app.evaluate(({ BrowserWindow, screen }) => {
      const w = globalThis.__forsionDictation.capsule.window()
      if (!w) return null
      return { visible: w.isVisible(), focused: w.isFocused(), focusable: w.isFocusable(), onTop: w.isAlwaysOnTop(), focusedWindowIsCapsule: BrowserWindow.getFocusedWindow() === w, bounds: w.getBounds(),
        hwnd: w.getNativeWindowHandle().readBigUInt64LE().toString(), workArea: screen.getDisplayMatching(w.getBounds()).workArea }
    })

    // ── 1. 官方插件缺省关:不占快捷键;窄接口上没有写字的方法 ──
    const s0 = await state()
    assert.equal(s0.enabled, false)
    assert.equal(await registered('Alt+Shift+Space'), false)
    assert.deepEqual(Object.keys(await win.evaluate(() => Object.fromEntries(Object.keys(window.tangu.dictation).map((k) => [k, 1])))).sort(), ['allowAccessibility', 'attach', 'onChange', 'setHotkey', 'state'])
    assert.ok((await win.evaluate(() => localStorage.getItem('amadeus.plugins.disabled'))).includes('voice-input'))
    ok('the official plugin ships off and claims no shortcut; the bridge has no way to type')

    // ── 2. 打开插件 → 主窗挂租约 → 注册快捷键、胶囊预先建好藏着;换键 ──
    await win.evaluate(() => {
      const off = JSON.parse(localStorage.getItem('amadeus.plugins.disabled') || '[]').filter((x) => x !== 'voice-input')
      localStorage.setItem('amadeus.plugins.disabled', JSON.stringify(off))
    })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await until(async () => (await state()).enabled, 'service enabled by the plugin lease')
    const defaultTaken = !(await registered('Alt+Shift+Space'))
    if (!winNative) {
      if (defaultTaken) console.log('NOTE: Alt+Shift+Space is taken by another app on this machine; continuing with the test shortcut')
      await win.evaluate(() => window.tangu.dictation.setHotkey('alt+shift+f9'))
      assert.equal(await registered('Alt+Shift+F9'), true)
      assert.equal(await registered('Alt+Shift+Space'), false)
      assert.equal((await state()).hotkey, 'alt+shift+f9')
    } else {
      assert.equal(defaultTaken, false, 'the dedicated Windows runner must accept the default shortcut')
    }
    const prepared = await until(capsuleInfo, 'capsule window prepared')
    assert.equal(prepared.visible, false)
    assert.equal(prepared.focusable, false)
    ok(winNative ? 'enabling registers the default global shortcut and prepares a hidden capsule'
      : 'enabling the plugin registers the global shortcut; changing it re-registers; the capsule waits hidden')

    // 胶囊页:麦克风换成合成音
    const capsule = await prepareSyntheticCapsule(app)

    if (winNative) {
      await verifyWindows({ app, win, capsule, electronPid, state, registered, ctl, capsuleInfo, shots, ok })
      console.log(`\n${passed} passed. Screenshots: ${shots}`)
      return
    }

    // DICTATION_HOLD=<秒>:停在这里给 computer use 那一轮用(真按快捷键 ⌥⇧F9、真点胶囊上的按钮),每次状态变化打印前台应用;不跑后面的断言。
    const hold = Number(process.env.DICTATION_HOLD || 0)
    if (hold > 0) {
      console.log(`HOLD ${hold}s: press Alt+Shift+F9 in any app (Forsion pid ${electronPid}); capsule clicks are real OS clicks now`)
      let last = ''
      const end = Date.now() + hold * 1000
      while (Date.now() < end) {
        const s = await ctl('state')
        const c = await capsuleInfo()
        const line = `${s.phase}${s.failure ? ':' + s.failure : ''} front=${frontPid()} capsuleVisible=${!!c?.visible} capsuleFocused=${!!c?.focused} forsionFocusedWindow=${await app.evaluate(({ BrowserWindow }) => !!BrowserWindow.getFocusedWindow())}`
        if (line !== last) { console.log(new Date().toISOString().slice(11, 23), line); last = line }
        await sleep(150)
      }
      return
    }

    // ── 3. Forsion 自己的输入框:胶囊不抢焦点,实时字出现在胶囊上,写进光标处 ──
    await app.evaluate(({ app: a, BrowserWindow }) => {
      a.focus({ steal: true })
      const main = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('dictation.html'))
      main?.focus()
    })
    const input = win.locator('.t2-chat-view:visible .t2c-ta').first()
    await input.click()
    await input.fill('记一下：')
    await until(async () => frontPid() === electronPid, 'Forsion in front')
    await ctl('toggle')
    await until(async () => (await phase()) === 'listening', 'listening')
    const shown = await until(async () => { const c = await capsuleInfo(); return c?.visible && c }, 'capsule visible')
    assert.equal(shown.focused, false)
    assert.equal(shown.focusedWindowIsCapsule, false)
    assert.equal(shown.onTop, true)
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL().includes('dictation.html') ?? null), false)
    assert.equal(frontPid(), electronPid)
    assert.equal(await registered('Escape'), true)
    await capsule.waitForFunction(() => /今天/.test(document.querySelector('.dcap-line')?.textContent || ''), null, { timeout: 8000 })
    await capsule.screenshot({ path: path.join(shots, 'listening.png') })
    await ctl('toggle')
    await win.waitForFunction(() => [...document.querySelectorAll('.t2-chat-view .t2c-ta')].some((t) => t.checkVisibility() && t.value === '记一下：今天讨论了三件事。'), null, { timeout: 10_000 })
    await until(async () => (await phase()) === 'idle', 'idle after done')
    assert.equal(await registered('Escape'), false)
    assert.equal((await capsuleInfo()).visible, false)
    ok('own window: capsule never takes focus, live text shows, the result lands at the caret, Esc is released')

    // ── 4. 密码框:不写,留复制(复制走私有剪贴板)──
    await win.evaluate(() => {
      const i = document.createElement('input')
      i.type = 'password'
      i.id = 'dictation-e2e-pw'
      i.style.cssText = 'position:fixed;left:12px;top:12px;z-index:2147483647'
      document.body.append(i)
      i.focus()
    })
    await ctl('toggle')
    await until(async () => (await phase()) === 'listening', 'listening (password)')
    await capsule.waitForFunction(() => /今天/.test(document.querySelector('.dcap-line')?.textContent || ''), null, { timeout: 8000 })
    await ctl('toggle')
    const refused = await until(async () => { const s = await ctl('state'); return s.phase === 'failed' && s }, 'refusal')
    assert.equal(refused.failure, 'secure-field')
    assert.equal(refused.text, '今天讨论了三件事。')
    assert.equal(await win.evaluate(() => document.getElementById('dictation-e2e-pw').value), '')
    await capsule.waitForSelector('.dcap-primary', { timeout: 5000 })
    await capsule.screenshot({ path: path.join(shots, 'refused-password.png') })
    await capsule.click('.dcap-primary')
    await until(async () => (await ctl('state')).copied, 'copied')
    assert.deepEqual(readBoard(), [{ 'public.utf8-plain-text': '今天讨论了三件事。' }])
    await win.evaluate(() => document.getElementById('dictation-e2e-pw').remove())
    await until(async () => (await phase()) === 'idle', 'idle after copy')
    ok('password field: nothing typed, Copy puts the text on the clipboard')

    // ── 5. 别的应用在前台(Finder):胶囊出现、点胶囊上的按钮,前台都不变;剪贴板事务:写完原样还原 ──
    const finder = finderPid()
    if (!finder) throw new Error('Finder is not running')
    activatePid(finder)
    await until(async () => frontPid() === finder, 'Finder in front')
    seedBoard()
    const seeded = readBoard()
    await ctl('toggle')
    await until(async () => (await phase()) === 'listening', 'listening (external)')
    await until(async () => (await capsuleInfo())?.visible, 'capsule visible over Finder')
    await sleep(300)
    assert.equal(frontPid(), finder, 'showing the capsule must not bring Forsion to the front')
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === null), true)
    await capsule.waitForFunction(() => /今天/.test(document.querySelector('.dcap-line')?.textContent || ''), null, { timeout: 8000 })
    await capsule.click('.dcap-primary') // 「完成」(页内点击;系统级点击不激活要 computer use 那一轮验)
    await until(async () => ['done', 'idle'].includes(await phase()), 'inserted into Finder (private clipboard)', 12_000)
    assert.equal(frontPid(), finder)
    assert.deepEqual(readBoard(), seeded)
    ok('another app in front: capsule keeps it in front; clipboard transaction restores what the user had')

    // ── 6. 说着话切走了应用:不写,留复制 ──
    await until(async () => (await phase()) === 'idle', 'idle')
    activatePid(finder)
    await until(async () => frontPid() === finder, 'Finder in front again')
    seedBoard()
    await ctl('toggle')
    await until(async () => (await phase()) === 'listening', 'listening (switch away)')
    await capsule.waitForFunction(() => /今天/.test(document.querySelector('.dcap-line')?.textContent || ''), null, { timeout: 8000 })
    activatePid(electronPid)
    await until(async () => frontPid() === electronPid, 'Forsion in front (user switched)')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('dictation.html'))?.focus())
    await ctl('toggle')
    const moved = await until(async () => { const s = await ctl('state'); return s.phase === 'failed' && s }, 'target-changed')
    assert.equal(moved.failure, 'target-changed')
    assert.deepEqual(readBoard(), [{ 'public.utf8-plain-text': 'user clipboard', 'com.forsion.e2e.rich': 'rich' }])
    await capsule.screenshot({ path: path.join(shots, 'target-changed.png') })
    await capsule.click('.dcap-primary')
    await until(async () => (await ctl('state')).copied, 'copied after target change')
    assert.deepEqual(readBoard(), [{ 'public.utf8-plain-text': '今天讨论了三件事。' }])
    ok('switching apps mid-dictation: nothing typed into the new app, Copy offered')

    // ── 7. Esc(取消)只在有胶囊时是全局键 ──
    await until(async () => (await phase()) === 'idle', 'idle')
    assert.equal(await registered('Escape'), false)
    await ctl('toggle')
    await until(async () => (await phase()) === 'listening', 'listening (cancel)')
    assert.equal(await registered('Escape'), true)
    await ctl('cancel')
    assert.equal(await phase(), 'idle')
    assert.equal(await registered('Escape'), false)
    await until(async () => !(await capsuleInfo()).visible, 'capsule hidden after cancel')
    ok('Esc is global only while the capsule is up; cancel discards')

    // ── 8. 关掉插件:租约随主窗重载撤掉,快捷键撤、胶囊收 ──
    await win.evaluate(() => {
      const off = JSON.parse(localStorage.getItem('amadeus.plugins.disabled') || '[]')
      if (!off.includes('voice-input')) off.push('voice-input')
      localStorage.setItem('amadeus.plugins.disabled', JSON.stringify(off))
    })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await until(async () => !(await state()).enabled, 'service off after disabling the plugin')
    assert.equal(await registered('Alt+Shift+F9'), false)
    assert.equal(await capsuleInfo(), null)
    ok('disabling the plugin releases the shortcut and closes the capsule')

    assert.ok(sessions >= 4, `expected several streaming sessions, got ${sessions}`)
    console.log(`\n${passed} passed. Screenshots: ${shots}`)
  } finally {
    try { if (userFront) activatePid(userFront) } catch { /* ignore */ }
    if (!winNative) try { board('pb.releaseGlobally; ""') } catch { /* ignore */ }
    if (ctx) await ctx.close()
    server.close()
  }
}

main().catch((e) => { console.error('FAIL', e); process.exit(1) })
