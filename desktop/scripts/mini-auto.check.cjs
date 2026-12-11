/** Automatic Mini: real IPC, two isolated Electron processes and a replayable running session.
 * Default: companion process owns OS focus; helper lease is simulated (no physical HID).
 * npm run build && npm run check:miniauto
 * --native-helper [executable | .app]: real helper/HID path against our own fixture window. A path ending in .app is
 *   started through LaunchServices on a socket of its own, so macOS grants it by its own bundle id and certificate
 *   (a bare executable inherits this terminal's grants, which usually lack Accessibility). It moves the real pointer.
 * --raise-only (with --native-helper): instead of the HID leg, the helper brings the fixture app forward with no
 *   physical input, which is what the adapter does for a covered web page. Nothing touches the pointer. Needs a helper
 *   that signals such a raise (Computer Use after 0.7.2); with an older one "a raise without input opens the current
 *   conversation" is red, which is the negative control. */
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const nativeArg = process.argv.indexOf('--native-helper')
const nativePath = nativeArg < 0 ? null : process.argv[nativeArg + 1]
const nativeExecutable = nativeArg < 0 ? null : (nativePath && !nativePath.startsWith('--') ? nativePath : '/Applications/tangu-computer-use.app/Contents/MacOS/bridge')
// --other-space <CU plugin checkout> adds the actual background click, desktop transition and chat handback.
const crossArg = process.argv.indexOf('--other-space')
const crossPlugin = crossArg >= 0 ? path.resolve(process.argv[crossArg + 1]) : null
const raiseOnly = process.argv.includes('--raise-only')
const ROOT = path.resolve(__dirname, '..'), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-mini-auto-'))
const pause = (ms) => new Promise((r) => setTimeout(r, ms)), results = []
function check(name, ok) { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) throw new Error(name) }
async function until(fn, timeout = 20000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { const v = await fn(); if (v) return v; await pause(80) }
  throw new Error('Timed out: ' + fn.toString())
}

// Live replay has independent SSE clients for main + Mini. All unrelated boot endpoints use the common stub.
async function liveBackend() {
  const stub = await startStubEngine({ sessions: [{ id: 'current-cu', title: 'Computer Use current conversation', created_at: '2026-09-08T00:00:00Z', updated_at: '2026-09-08T00:00:00Z', agent_config: { execMode: 'host' } }] })
  const runs = []
  const emit = (run, type, payload) => {
    const event = { seq: run.events.length + 1, type, payload }
    run.events.push(event)
    for (const res of run.clients) { res.write(`data: ${JSON.stringify(event)}\n\n`); if (type === 'done') res.end() }
    if (type === 'done') { run.status = 'done'; run.clients.clear() }
  }
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://test'), p = u.pathname
    const json = (body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (p === '/agent/runs' && req.method === 'POST') {
      let raw = ''; for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw), id = `r${runs.length + 1}`
      const run = { id, sessionId: body.session_id, status: 'running', assistant_message_id: `a-${id}`, events: [], clients: new Set() }
      runs.push(run); emit(run, 'token', { delta: `Working in the foreground (${id}).` })
      return json({ runId: id, assistantMessageId: run.assistant_message_id, userMessageId: `u-${id}` })
    }
    if (p === '/agent/runs' && req.method === 'GET') return json({ runs: runs.filter((r) => r.sessionId === u.searchParams.get('session_id')).map(({ id, status, assistant_message_id }) => ({ id, status, assistant_message_id })) })
    if (/^\/agent\/runs\/[^/]+\/events$/.test(p)) {
      const run = runs.find((r) => r.id === p.split('/')[3])
      if (!run) return json({})
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      for (const event of run.events) res.write(`data: ${JSON.stringify(event)}\n\n`)
      if (run.status === 'done') return res.end()
      run.clients.add(res); res.on('close', () => run.clients.delete(res)); return
    }
    const proxy = http.request(stub.url + req.url, { method: req.method, headers: req.headers }, (incoming) => {
      res.writeHead(incoming.statusCode, incoming.headers); incoming.pipe(res)
    })
    res.once('close', () => proxy.destroy())
    proxy.on('error', () => { if (!res.destroyed) { res.writeHead(502); res.end() } }); req.pipe(proxy)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}`, runs, emit,
    close: async () => { for (const run of runs) for (const res of run.clients) res.end(); server.close(); server.closeAllConnections(); await stub.close() } }
}

async function main() {
  const isWindows = process.platform === 'win32'
  if (isWindows && !nativePath) throw new Error('Pass --native-helper <windows-bridge.exe> on Windows')
  if (!isWindows && process.platform !== 'darwin') { console.log('SKIP automatic Mini requires the macOS foreground helper'); return }
  const backend = await liveBackend(), userData = path.join(temp, 'userdata'), shots = path.join(temp, 'screenshots')
  fs.mkdirSync(userData + '-dev', { recursive: true }); fs.mkdirSync(shots)
  fs.writeFileSync(path.join(userData + '-dev', 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: backend.url, token: 'mini-auto-test-token' }))
  const externalEntry = path.join(temp, 'external.cjs')
  fs.writeFileSync(externalEntry, `const { app, BrowserWindow } = require('electron'); app.whenReady().then(() => {
    const w = new BrowserWindow({ width: 540, height: 240, title: 'Mini automatic test — foreground fixture' });
    w.loadURL('data:text/html,<h2>Computer Use foreground fixture</h2><p>Isolated test window for Mini Panel.</p>');
  });`)
  const isolatedExe = isWindows ? path.join(temp, 'windows-bridge.exe') : null
  if (isolatedExe) fs.copyFileSync(nativeExecutable, isolatedExe)
  let windowsHelper
  let cleanupSpaceFixture
  let app, external, independent, mockSocket, externalPid, heartbeat, nativeHelper, nativeAsk, nativeStarted = false
  const signal = () => { const now = Date.now(); fs.writeFileSync(path.join(temp, 'foreground.json'), JSON.stringify({ v: 1, active: true, updatedAt: now, expiresAt: now + 2500, helperPid: process.pid, targetPid: externalPid })) }
  const startInput = () => { signal(); heartbeat = setInterval(signal, 500) }
  const stopInput = () => { clearInterval(heartbeat); heartbeat = null; fs.rmSync(path.join(temp, 'foreground.json'), { force: true }) }
  try {
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT], cwd: ROOT,
      // Focus semantics are the subject here (restore on run end), so opt out of harness-quiet windows.
      env: { ...process.env, TANGU_HARNESS_QUIET: '0', TANGU_HOME: temp, TANGU_BACKEND_URL: backend.url, PI_CU_SOCKET_PATH: path.join(temp, 'bridge.sock'), ...(isolatedExe && { PI_COMPUTER_USE_WINDOWS_HELPER_PATH: isolatedExe }) } })
    const win = await app.firstWindow(), errors = []
    app.on('window', (page) => page.on('pageerror', (e) => errors.push(e.message)))
    win.on('pageerror', (e) => errors.push(e.message))
    await win.waitForSelector('.dv-groupview', { timeout: 30000, state: 'attached' })
    check('main window left onboarding', await skipOnboarding(win))
    await win.waitForSelector('.t2c-ta')
    const send = async () => {
      await win.locator('.t2c-ta').first().fill('Continue Computer Use')
      await win.locator('.t2c-ta').first().press('Enter')
      return until(() => backend.runs.at(-1)?.status === 'running' && backend.runs.at(-1))
    }
    const focusMain = async () => {
      await app.evaluate(({ app, BrowserWindow }) => { app.focus({ steal: true }); const w = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('window=')); w.show(); w.focus() })
      await until(() => app.evaluate(({ BrowserWindow }) => !!BrowserWindow.getFocusedWindow()))
    }
    const autoWindows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('transient=1')).map((w) => ({ id: w.id, visible: w.isVisible(), focused: w.isFocused() })))
    const autoVisible = async () => (await autoWindows()).find((w) => w.visible)
    let run = await send()
    await win.waitForSelector(`[data-chat-surface="chat"][data-session-id="${run.sessionId}"]`)
    if (!nativeExecutable) {
      await focusMain(); startInput(); await pause(700)
      check('foreground calls inside Forsion do not open Mini', (await autoWindows()).length === 0)
      stopInput()
    }
    external = await electron.launch({ args: [`--user-data-dir=${path.join(temp, 'external-data')}`, externalEntry], cwd: ROOT })
    const focusExternal = async () => {
      await external.evaluate(({ app, BrowserWindow }) => { app.focus({ steal: true }); BrowserWindow.getAllWindows()[0].focus() })
      await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === null))
    }
    externalPid = await external.evaluate(() => process.pid)
    if (!nativeExecutable) { // Model the reader's focus query as well as the lease.
      mockSocket = require('node:net').createServer(client => client.once('data', () => client.end(JSON.stringify({ok: true, result: {pid: externalPid}}) + '\n')))
      await new Promise(resolve => mockSocket.listen(path.join(temp, 'bridge.sock'), resolve))
    }
    await external.firstWindow(); await focusExternal(); await pause(500)
    check('external focus without physical input does not open Mini', (await autoWindows()).length === 0)
    const savedMini = await win.evaluate(() => { localStorage.setItem('forsion_mini_active_space', 'amadeus'); return Object.fromEntries(Object.entries(localStorage).filter(([k]) => /mini/.test(k))) })
    if (isWindows) {
      windowsHelper = require('node:child_process').spawn(isolatedExe, [], {
        stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
      })
      const lines = require('node:readline').createInterface({ input: windowsHelper.stdout })[Symbol.asyncIterator]()
      let id = 0
      const ask = async (cmd, args = {}) => {
        windowsHelper.stdin.write(JSON.stringify({ protocolVersion: 4, id: String(++id), cmd, args }) + '\n')
        const { value } = await lines.next()
        const result = JSON.parse(value)
        if (!result.ok || result.id !== String(id)) throw new Error(JSON.stringify(result))
        return result.result
      }
      const frontPid = async () => (await ask('getFrontmost')).pid
      const targetWindow = async () => (await ask('listRoots', { pid: externalPid })).roots.find((root) => root.pid === externalPid)
      let target = await targetWindow()
      check('native Windows helper discovers the fixture HWND', Number.isSafeInteger(target?.windowId))
      const input = async (current) => {
        const look = await ask('look', { pid: externalPid, windowId: target.windowId, includeImage: true, readText: 'never' })
        await until(async () => await frontPid() === externalPid)
        return ask('act', { pid: externalPid, lookId: look.lookId, runId: current.id,
          action: 'moveMouse', target: { x: 120, y: 100 }, policy: 'foreground', deferRootDelta: true })
      }
      check('native Windows input used the foreground route', (await input(run)).performed?.delivery === 'hid')
      await until(autoVisible)
      const mini = await until(() => app.windows().find((w) => w.url().includes('transient=1')))
      await mini.getByText('Working in the foreground (r1).', { exact: true }).waitFor()
      await mini.screenshot({ path: path.join(shots, 'windows-native-mini.png') })
      const lease = JSON.parse(fs.readFileSync(path.join(temp, 'foreground.json'), 'utf8'))
      check('Windows native lease names the exact origin run and target PID', lease.runId === run.id && lease.targetPid === externalPid)
      check('automatic Mini preserves target focus', await frontPid() === externalPid && !(await autoVisible()).focused)
      await until(() => Date.now() >= lease.expiresAt)
      check('the current conversation persists after the short lease expires', !!await autoVisible())
      const mainPid = await app.evaluate(() => process.pid)
      backend.emit(run, 'done', {})
      await until(async () => (await autoWindows()).length === 0)
      check('run completion closes automatic Mini and returns OS focus to the originating window', await until(async () => await frontPid() === mainPid))
      console.log(JSON.stringify({ run: run.id, fixtureHwnd: target.windowId, previousForeground: externalPid, foreground: await frontPid(), origin: mainPid }))
      check('the originating conversation is visible after handback', await win.locator(`[data-chat-surface="chat"][data-session-id="${run.sessionId}"]`).first().isVisible())
      run = await send()
      // A newly opened fixture takes foreground as a normal user application.
      await external.close()
      external = await electron.launch({
        args: [`--user-data-dir=${path.join(temp, 'second-target-data')}`, externalEntry], cwd: ROOT,
      })
      await external.firstWindow()
      externalPid = await external.evaluate(() => process.pid)
      target = await targetWindow()
      check('a second fixture takes foreground for the second run', await until(async () => await frontPid() === externalPid))
      await input(run)
      await until(autoVisible)
      independent = await electron.launch({ args: [`--user-data-dir=${path.join(temp, 'independent-data')}`, externalEntry], cwd: ROOT })
      await independent.firstWindow()
      const independentPid = await independent.evaluate(() => process.pid)
      check('a third fixture takes foreground before the run completes', await until(async () => await frontPid() === independentPid))
      backend.emit(run, 'done', {})
      await until(async () => (await autoWindows()).length === 0)
      await pause(1000)
      check('handback preserves a third application chosen by the user', await frontPid() === independentPid)
      check('no renderer errors', errors.length === 0)
      console.log(`SCREENSHOTS ${shots}\n${results.filter(Boolean).length}/${results.length} passed (real Windows helper)`)
      return
    }
    if (nativeExecutable) {
      // The native executable alone owns foreground.json and the physical cursor.
      // Keep a real running-session SSE fixture so no model/provider is needed.
      const net = require('net'), { spawn } = require('child_process')
      nativeAsk = (payload) => new Promise((resolve, reject) => {
        const socket = net.createConnection(path.join(temp, 'bridge.sock')); let data = ''
        const finish = (error, value) => { clearTimeout(timer); socket.destroy(); error ? reject(error) : resolve(value) }
        const timer = setTimeout(() => finish(new Error(`Native timeout: ${payload.cmd}`)), 20000)
        socket.on('error', (error) => finish(error))
        socket.on('connect', () => socket.write(JSON.stringify({ id: 'mini-native', ...payload }) + '\n'))
        socket.on('data', (chunk) => {
          data += chunk; if (!data.includes('\n')) return
          try { const response = JSON.parse(data.split('\n')[0]); finish(response.ok ? null : new Error(JSON.stringify(response.error)), response.result) }
          catch (error) { finish(error) }
        })
      })
      const viaApp = nativeExecutable.endsWith('.app')
      let nativeError
      if (viaApp) { nativeStarted = true; require('child_process').execFileSync('open', ['-n', '-g', nativeExecutable, '--args', 'serve', '--socket', path.join(temp, 'bridge.sock')]) }
      else { nativeHelper = spawn(nativeExecutable, ['serve', '--socket', path.join(temp, 'bridge.sock')], { stdio: 'ignore' }); nativeHelper.on('error', (error) => { nativeError = error }) }
      const diagnostics = await until(async () => { if (nativeError) throw nativeError; return nativeAsk({ cmd: 'diagnostics' }).catch(() => false) })
      check('real helper has Accessibility permission', diagnostics.accessibility === true)
      const initial = JSON.parse(fs.readFileSync(path.join(temp, 'foreground.json'), 'utf8'))
      check('packaged helper creates its own idle signal', initial.v === 1 && !initial.active && (viaApp ? Number.isInteger(initial.helperPid) : initial.helperPid === nativeHelper.pid))
      const pid = await external.evaluate(() => process.pid)
      const roots = await nativeAsk({ cmd: 'listWindows', pid })
      const target = roots.find((w) => w.windowId)
      check('native helper resolves only the owned fixture window', !!target)
      const mainFocused = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getFocusedWindow(); return !!w && !w.webContents.getURL().includes('window=') })
      if (raiseOnly) {
        // A raise with no physical input: the adapter brings a covered page's app forward (restoreUserFocus). It takes
        // the screen like a click does, so the conversation must appear and Forsion must come back when the run ends.
        await focusMain()
        check('Mini is absent before the raise', (await autoWindows()).length === 0)
        let recoveryPid = pid, recoveryWindow = target.windowId, readPlacement
        if (crossPlugin) {
          const fx = await import(require('node:url').pathToFileURL(path.join(crossPlugin, 'scripts/vision-fixtures.mjs')).href)
          const stateFile = path.join(temp, 'other-space.json')
          const boot = await fx.launchFixture(await fx.buildFixture('melody'), stateFile, { behind: true, args: ['--inactive-space'] })
          cleanupSpaceFixture = () => fx.quitFixture(boot.pid)
          recoveryPid = boot.pid
          recoveryWindow = boot.windowNumber
          readPlacement = () => fx.readState(stateFile)
          const placement = boot.spaceTest
          check('fixture starts on another desktop', placement.membership.includes(placement.target) && placement.current !== placement.target)
          const root = (await nativeAsk({cmd: 'listRoots', pid: recoveryPid})).roots.find(w => w.windowId === recoveryWindow)
          const look = await nativeAsk({cmd: 'look', pid: recoveryPid, windowId: recoveryWindow, windowRef: root.windowRef, includeImage: true, readText: 'never'})
          await nativeAsk({cmd: 'act', pid: recoveryPid, lookId: look.lookId, runId: run.id, action: 'click', policy: 'ax_only',
            target: {x: Math.round(look.image.width * 0.96), y: Math.round(look.image.height * 0.12)}, params: {button: 'left', delivery: 'pid'}})
          check('background attempt leaves the original desktop active', readPlacement().activeTestSpace === placement.current && !await autoVisible())
        }
        const raised = await nativeAsk({cmd: 'restoreUserFocus', pid: recoveryPid, windowId: recoveryWindow, runId: run.id, recoverBackgroundClick: !!crossPlugin})
        check('helper brings the fixture app forward with no physical input', raised.appRestored === true && await until(async () => (await nativeAsk({ cmd: 'getFrontmost' })).pid === recoveryPid))
        check('a raise without input opens the current conversation', !!await until(autoVisible, 5000).catch(() => null))
        check('the raised app keeps the focus', (await nativeAsk({ cmd: 'getFrontmost' })).pid === recoveryPid)
        await pause(1300)
        check('the one-second lease has run out and the conversation stays', JSON.parse(fs.readFileSync(path.join(temp, 'foreground.json'), 'utf8')).expiresAt < Date.now() && !!await autoVisible())
        backend.emit(run, 'done', {}); await until(async () => (await autoWindows()).length === 0)
        check('run completion after a raise closes the conversation panel', true)
        check('run completion after a raise returns focus to the Forsion main window', await until(mainFocused))
        const chat = win.locator(`[data-chat-surface="chat"][data-session-id="${run.sessionId}"]`).first()
        check('the originating conversation is visible in the returned window', await chat.isVisible())
        if (readPlacement) {
          check('handback returns to the desktop that contains the originating chat', await until(() => readPlacement().activeTestSpace === readPlacement().spaceTest.current))
          check('Mini handback included an actual Space transition', readPlacement().events.filter(e => e.kind === 'spaceChanged').length >= 2)
          console.log('Cross-Space Mini handback verified')
          return
        }
        run = await send()
        await nativeAsk({ cmd: 'restoreUserFocus', pid, windowId: target.windowId, runId: run.id })
        await until(autoVisible)
        independent = await electron.launch({args: [`--user-data-dir=${path.join(temp, 'independent-data')}`, externalEntry], cwd: ROOT})
        await independent.firstWindow()
        const otherPid = await independent.evaluate(({app, BrowserWindow}) => { app.focus({steal: true}); BrowserWindow.getAllWindows()[0].focus(); return process.pid })
        await until(async () => (await nativeAsk({cmd: 'getFrontmost'})).pid === otherPid)
        backend.emit(run, 'done', {}); await until(async () => (await autoWindows()).length === 0); await pause(1100)
        check('ending a task leaves the user in the third application they chose', (await nativeAsk({cmd: 'getFrontmost'})).pid === otherPid)
        check('no renderer errors', errors.length === 0)
        console.log(`SCREENSHOTS ${shots}\n${results.filter(Boolean).length}/${results.length} passed (real native helper, raise only)`)
        return
      }
      const look = await nativeAsk({ cmd: 'look', pid, windowId: target.windowId, includeImage: true, readText: 'never' })
      await focusMain()
      check('Mini is absent before real foreground activation', (await autoWindows()).length === 0)
      const move = (x) => nativeAsk({ cmd: 'act', pid, lookId: look.lookId, action: 'moveMouse', runId: run.id, target: { x, y: 100 }, policy: 'foreground', cursorOverlay: false, deferRootDelta: true })
      const action = await move(100)
      check('real physical input activates the external fixture', action.performed?.delivery === 'hid' && (await nativeAsk({ cmd: 'getFrontmost' })).pid === pid)
      await until(autoVisible)
      const mini = await until(() => app.windows().find((w) => w.url().includes('transient=1')))
      await mini.getByText('Working in the foreground (r1).', { exact: true }).waitFor()
      check('native foreground input automatically opens the current conversation', true)
      check('automatic Mini leaves focus in the external app', (await nativeAsk({ cmd: 'getFrontmost' })).pid === pid)
      await pause(700)
      const lease = JSON.parse(fs.readFileSync(path.join(temp, 'foreground.json'), 'utf8'))
      check('real short-input lease expires while Mini keeps the current run visible', lease.expiresAt < Date.now() && !!await autoVisible())
      const nativeBounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('transient=1')).getBounds())
      const parked = await nativeBounds()
      await move(148); await pause(650)
      check('real mouse movement leaves the parked Mini in place', JSON.stringify(parked) === JSON.stringify(await nativeBounds()))
      await mini.screenshot({ path: path.join(shots, 'native-current-conversation.png') })
      backend.emit(run, 'token', { delta: ' Real native input completed.' })
      await mini.getByText('Working in the foreground (r1). Real native input completed.', { exact: true }).waitFor()
      check('current conversation continues streaming after native input', true)
      backend.emit(run, 'done', {}); await until(async () => (await autoWindows()).length === 0)
      check('run completion closes native-triggered Mini', true)
      check('run completion returns focus to the Forsion main window', await until(() => app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getFocusedWindow(); return !!w && !w.webContents.getURL().includes('window=') })))
      check('no renderer errors', errors.length === 0)
      console.log(`SCREENSHOTS ${shots}\n${results.filter(Boolean).length}/${results.length} passed (real native helper)`)
      return
    }
    startInput(); await until(autoVisible)
    const mini = await until(() => app.windows().find((w) => w.url().includes('transient=1')))
    await mini.getByText('Working in the foreground (r1).', { exact: true }).waitFor()
    check('opens current streaming conversation without ever opening manual Mini', true)
    check('automatic window never steals external app focus', await app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === null))
    await mini.screenshot({ path: path.join(shots, 'automatic-current-conversation.png') })
    const autoBounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('transient=1')).getBounds())
    const parked = await autoBounds()
    const area = await app.evaluate(({ screen }) => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea)
    check('parks at the top-right of the work area', parked.x === area.x + area.width - parked.width - 24 && parked.y === area.y + 24)
    // Hold focus in the companion process, control only the cursor samples, and record the real OS window position.
    await app.evaluate(({ screen, BrowserWindow }, b) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('transient=1'))
      globalThis.__miniCursor = { x: b.x - 400, y: b.y + 300 }
      screen.getCursorScreenPoint = () => globalThis.__miniCursor
      globalThis.__miniIgnore = []; const set = w.setIgnoreMouseEvents.bind(w)
      w.setIgnoreMouseEvents = (v) => { globalThis.__miniIgnore.push(v); set(v) }
    }, parked)
    const lastIgnore = () => app.evaluate(() => globalThis.__miniIgnore.at(-1))
    await app.evaluate(() => { globalThis.__miniCursor.x += 240 }); await pause(250)
    check('pointer movement never moves the automatic Mini', JSON.stringify(parked) === JSON.stringify(await autoBounds()))
    await app.evaluate((_, b) => { globalThis.__miniCursor = { x: b.x + 100, y: b.y + 20 } }, parked); await pause(200)
    check('the card is grabbable under the pointer', await lastIgnore() === false)
    await app.evaluate(() => { globalThis.__miniCursor.x -= 600 }); await pause(200)
    check('elsewhere, clicks pass through to the app Computer Use is driving', await lastIgnore() === true)
    // A real press on the header leaves Forsion active with the card itself key (not the main window), so
    // hasForsionFocus() excludes it. Only real input reproduces that end state: app.focus() makes the main
    // window key first. Verified with a real mouse drag on 2026-09-28 (see docs/customization/mini-panel-development.md).
    stopInput(); await pause(700)
    check('remains visible between foreground calls in the same run', !!await autoVisible())
    backend.emit(run, 'token', { delta: ' Progress continues between calls.' })
    await mini.getByText('Working in the foreground (r1). Progress continues between calls.', { exact: true }).waitFor()
    check('same session continues streaming in the temporary window', true)
    await focusMain(); await until(async () => (await autoWindows()).length === 0)
    check('returning focus to Forsion closes the temporary window', true)
    check('temporary window preserves saved manual Space and layouts', JSON.stringify(savedMini) === JSON.stringify(await win.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => /mini/.test(k))))))
    await focusExternal(); startInput(); await until(autoVisible)
    backend.emit(run, 'done', {}); await until(async () => (await autoWindows()).length === 0)
    check('run completion closes automatic Mini even while a helper lease remains', true)
    check('run completion returns focus to the Forsion window the user started from', await until(() => app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getFocusedWindow(); return !!w && !w.webContents.getURL().includes('window=') })))
    await win.screenshot({ path: path.join(shots, 'restored-main-window.png') })
    stopInput(); await focusMain()
    await win.evaluate(() => window.tangu.openMini({ spaceId: 'amadeus' }))
    const manual = await until(() => app.windows().find((w) => w.url().includes('window=mini') && !w.url().includes('transient=1')))
    await manual.waitForSelector('.mini-card-shell[data-space="amadeus"]')
    await focusMain(); run = await send(); await focusExternal(); startInput(); await pause(700)
    check('visible manual Mini is preserved without an extra automatic window', (await autoWindows()).length === 0 && await manual.locator('.mini-card-shell[data-space="amadeus"]').count() === 1)
    stopInput(); await pause(700)
    const manualState = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('window=mini')); w.hide(); return { id: w.id, bounds: w.getBounds() } })
    // A fresh run resets the explicit manual-open suppression.
    backend.emit(run, 'done', {}); await focusMain(); run = await send(); await focusExternal(); startInput(); await until(autoVisible)
    backend.emit(run, 'done', {}); await until(async () => (await autoWindows()).length === 0)
    check('hidden manual Mini keeps its original window, content and bounds', await app.evaluate(({ BrowserWindow }, saved) => { const w = BrowserWindow.fromId(saved.id); return !!w && !w.isVisible() && JSON.stringify(w.getBounds()) === JSON.stringify(saved.bounds) }, manualState)
      && await manual.locator('.mini-card-shell[data-space="amadeus"]').count() === 1)
    stopInput(); await focusMain(); run = await send(); await focusExternal(); startInput(); await until(autoVisible)
    await win.evaluate(() => window.tangu.openMini()) // Same toggle as Cmd+Shift+M.
    await until(async () => (await autoWindows()).length === 0)
    // 11-07 Mini 多开(LCL 表面规范第二期):接管的会话是另一个实体,开在它自己那一扇;藏着的笔记 Mini 原样留着
    const takeover = await until(async () => {
      for (const w of app.windows()) if (!w.isClosed() && w.url().includes('window=mini') && !w.url().includes('transient=1')
        && await w.locator(`.mini-tangu [data-session-id="${run.sessionId}"]`).count().catch(() => 0)) return w
    })
    check('manual toggle takes over the exact automatic conversation, in its own Mini', takeover !== manual
      && await manual.locator('.mini-card-shell[data-space="amadeus"]').count() === 1)
    const takeoverId = await (await app.browserWindow(takeover)).evaluate((w) => w.id)
    backend.emit(run, 'done', {}); await pause(500)
    check('run completion leaves the taken-over manual Mini open', await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isVisible(), takeoverId))
    check('no renderer errors', errors.length === 0)
    console.log(`SCREENSHOTS ${shots}`)
  } catch (e) {
    console.error(e)
    if (app) for (const [i, page] of app.windows().entries()) { await page.screenshot({ path: path.join(shots, `failure-${i}.png`) }).catch(() => {}); console.log((await page.locator('body').innerText().catch(() => '')).slice(0, 2200)) }
    console.error(`FAILURE_SCREENSHOTS ${shots}`); throw e
  } finally {
    windowsHelper?.kill()
    if (cleanupSpaceFixture) await cleanupSpaceFixture()
    if (nativeHelper || nativeStarted) {
      await nativeAsk({ cmd: 'shutdown' }).catch(() => {}); await pause(300)
      if (nativeHelper && nativeHelper.exitCode === null) nativeHelper.kill('SIGTERM')
    }
    if (!nativeExecutable) stopInput()
    mockSocket?.close(); if (independent) await independent.close().catch(() => {})
    if (external) await external.close().catch(() => {}); if (app) await app.close().catch(() => {}); await backend.close()
  }
  console.log(`${results.filter(Boolean).length}/${results.length} passed`)
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
