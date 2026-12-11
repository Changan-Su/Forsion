const assert = require('node:assert/strict')
const { execFile, spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { pathToFileURL } = require('node:url')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')

assert.equal(process.platform, 'win32')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.GITHUB_JOB, 'native-clipboard')

const evidence = path.resolve(process.argv[2])
const prior = 'Synthetic pre-dictation text'
const transcript = 'Native clipboard fixture transcript \u4f60\u597d'
const windowsPowerShell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
const write = (name, value) => fs.writeFile(path.join(evidence, name), value)
const read = name => fs.readFile(path.join(evidence, name), 'utf8')
const remove = name => fs.rm(path.join(evidence, name), { force: true })
const artifacts = []
const failures = []
const historyMode = process.argv[3] === 'history'
const chromeMode = process.argv[3] === 'chrome'

async function receipt(name, json = false) {
  const end = Date.now() + 25000
  do {
    const providerError = await read('provider.error').catch(() => '')
    if (providerError) throw new Error(providerError)
    try {
      const data = await read(name)
      if (data) return json ? JSON.parse(data) : data
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
    await delay(35)
  } while (Date.now() < end)
  throw new Error('Timed out waiting for ' + name)
}

function launch(args) {
  return spawn(windowsPowerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', ...args], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  })
}

async function rawWorker({ includeInHistory = false, inspectBitmap = false, coordinateLock = false, coordinateEmptyLock = false, observeHistoryOnly = false } = {}) {
  const worker = path.join(evidence, 'worker.mts')
  await fs.copyFile(path.join(__dirname, '../electron/dictation/winDriver.ts'), worker)
  const { WIN_DRIVER_SCRIPT } = await import(pathToFileURL(worker).href)
  let script = WIN_DRIVER_SCRIPT
  if (includeInHistory) {
    const lines = script.split('\n')
    const marker = lines.filter(line => line.includes("$data.SetData('CanIncludeInClipboardHistory'"))
    assert.equal(marker.length, 1)
    script = lines.filter(line => line !== marker[0]).join('\n')
  }
  if (observeHistoryOnly) {
    const start = script.indexOf('  $data = New-Object System.Windows.Forms.DataObject')
    const stop = script.indexOf("  if ($w -eq 'changed')", start)
    assert.ok(start >= 0 && stop > start)
    const productionWrite = script.slice(start, stop)
    const switcher = '    switch ($req.op) {'
    assert.ok(script.includes(switcher))
    const command = "\n      'history-clipboard-only' {\n  $before = Seq\n" + productionWrite + '        $r = @{ outcome = $w }\n      }'
    // Reuse the exact production payload and guarded native write without relying on an owned foreground window.
    script = script.replace(switcher, switcher + command)
  }
  if (inspectBitmap) {
    const point = '    if ($null -eq $d) { return'
    assert.ok(script.includes(point))
    const inspect = '    $formatType = if ($null -eq $d) { "null" } else { $d.GetType().FullName }' + '\n' +
      '    [Console]::Error.WriteLine("QA-FORMAT $fmt $formatType")' + '\n'
    script = script.replace(point, inspect + point)
  }
  if (coordinateLock) {
    const quote = name => "'" + path.join(evidence, name).replaceAll("'", "''") + "'"
    const point = '  $snap = New-Object System.Windows.Forms.DataObject'
    assert.ok(script.includes(point))
    // All clipboard reads still run against a genuine, held Win32 clipboard. This only schedules its release.
    const sync = [
      '  [Console]::Error.WriteLine("QA-LOCK read returned null: $($null -eq $old)")',
      "  [IO.File]::WriteAllText(" + quote('provider.unlock') + ", 'snapshot phase ended')",
      '  for ($try = 0; $try -lt 200 -and ![IO.File]::Exists(' + quote('provider.released') + '); $try++) { Start-Sleep -Milliseconds 10 }',
      '',
    ].join('\n')
    script = script.replace(point, sync + point)
  }
  if (coordinateEmptyLock) {
    const quote = name => "'" + path.join(evidence, name).replaceAll("'", "''") + "'"
    const point = '      $empty = [ForsionDictation]::IsClipboardEmpty($before)'
    assert.ok(script.includes(point))
    const sync = [
      '      if ($i -eq 0) {',
      '        [IO.File]::WriteAllText(' + quote('provider.request') + ", 'lock 160')",
      '        for ($try = 0; $try -lt 200 -and ![IO.File]::Exists(' + quote('provider.locked') + '); $try++) { Start-Sleep -Milliseconds 5 }',
      '      }',
      '',
    ].join('\n')
    script = script.replace(point, sync + point + '\n      [Console]::Error.WriteLine("QA-LOCK native empty probe attempt $i returned null: $($null -eq $empty)")')
  }
  const child = launch(['-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')])
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-3000) })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function next() {
    const result = await lines.next()
    if (result.done) throw new Error('Production worker exited before replying. ' + stderr)
    return JSON.parse(result.value.replace(/^\uFEFF/, ''))
  }
  assert.deepEqual(await next(), { ready: true })
  let id = 0
  return {
    async call(payload) {
      const sequence = ++id
      child.stdin.write(JSON.stringify({ ...payload, id: sequence }) + '\n')
      const { id: reply, ...result } = await next()
      assert.equal(reply, sequence)
      assert.equal(result.error, undefined, stderr)
      return result
    },
    getDiagnostics() { return stderr.split(/\r?\n/).filter(line => /QA-(FORMAT|LOCK|BITMAP)/.test(line)) },
    close() { child.kill() },
  }
}

async function provider(command, output) {
  await remove(output)
  await write('provider.request', command)
  return receipt(output)
}

async function nativeContents() {
  const [text, type, pixels, custom, sequence, history, roaming, dibHash, files] = (await provider('read', 'provider.read')).split('|')
  return { text, type: Number(type), pixels, custom: custom === 'True', sequence: Number(sequence), history, roaming, dibHash, files }
}

async function editorStatus(mode, requireForeground = true) {
  await remove(mode + '.json')
  await write(mode + '.request', '')
  const state = await receipt(mode + '.json', true)
  assert.equal(state.error, undefined)
  if (requireForeground) {
    assert.equal(state.foreground, true, JSON.stringify(state))
    assert.equal(state.focused, true, JSON.stringify(state))
  }
  return state
}

async function runCase(name, action) {
  try {
    await action()
    console.log('PASS ' + name)
  } catch (error) {
    failures.push({ name, error: error.stack })
    console.error('FAIL ' + name + ': ' + error.message)
  }
}

async function historyAction(mode, ...extra) {
  const { stdout } = await promisify(execFile)(windowsPowerShell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(__dirname, 'lib/dictation-history.ps1'), '-Evidence', evidence, '-Mode', mode, ...extra,
  ], { windowsHide: true, timeout: 25000 })
  return JSON.parse(stdout.trim())
}

async function verifyHistory() {
  const record = { mode: 'clipboard-history' }
  artifacts.push(record)
  try {
    record.settings = await historyAction('enable')
    assert.equal(record.settings.enabled, true, JSON.stringify(record.settings))
    assert.equal(record.settings.roaming, false)
    const since = Date.now() - 1000
    const positive = 'Forsion QA PUBLIC clipboard marker ' + since
    const protectedText = 'Forsion QA PROTECTED clipboard marker ' + since
    const markers = ['-Positive', positive, '-Protected', protectedText, '-Since', String(since)]
    async function insert(text, includeInHistory) {
      const state = await editorStatus('seed', false)
      const { target } = state
      const endToEnd = state.foreground && state.focused
      const driver = await rawWorker({ includeInHistory, observeHistoryOnly: !endToEnd })
      try {
        let result
        if (endToEnd) {
          assert.deepEqual((await driver.call({ op: 'front' })).front, target)
          result = driver.call({ op: 'insert', target, text, quiet: 0.09, maxWait: 2, settle: 3, deadline: Date.now() + 12000 })
        } else result = driver.call({ op: 'history-clipboard-only', text })
        let during
        const until = Date.now() + 2100
        do {
          during = await nativeContents()
          if (during.text === text) break
          await delay(35)
        } while (Date.now() < until)
        const response = await result
        if (!endToEnd) {
          assert.equal(response.outcome, 'ok')
          await delay(3000)
        }
        const after = await editorStatus(endToEnd ? 'read' : 'seed', endToEnd)
        const receipt = { endToEnd, target, during, response, editor: after.text, restored: after.clipboard,
          nativeForeground: state.foregroundWindow }
        assert.equal(during.text, text, JSON.stringify(receipt))
        assert.equal(during.history, includeInHistory ? 'missing' : '0', JSON.stringify(receipt))
        assert.equal(during.roaming, '0', JSON.stringify(receipt))
        assert.equal(after.text, endToEnd ? text : '')
        assert.equal(after.clipboard, 'synthetic prior clipboard')
        return receipt
      } finally { driver.close() }
    }
    record.publicInsert = await insert(positive, true)
    const end = Date.now() + 9000
    do {
      record.before = await historyAction('query', ...markers)
      assert.equal(record.before.status, 'Success', JSON.stringify(record.before))
      if (record.before.positive) break
      await delay(300)
    } while (Date.now() < end)
    assert.equal(record.before.positive, true, 'Windows did not retain the eligible control marker')
    record.protectedInsert = await insert(protectedText, false)
    await delay(1900)
    record.after = await historyAction('query', ...markers)
    assert.equal(record.after.status, 'Success')
    assert.equal(record.after.positive, true)
    assert.equal(record.after.protected, false)
    try {
      const panelTarget = await editorStatus('seed', false)
      record.panel = await historyAction('panel', ...markers, '-TargetHandle', String(panelTarget.target.window))
    } catch (error) { record.panel = { observed: false, cause: error.message } }
    if (record.panel.observed) {
      assert.equal(record.panel.protected, false)
      console.log('Win+V shell panel observed. Positive marker visible by UI Automation: ' + record.panel.positive)
    } else console.log('Windows history API passed. The Win+V shell panel was not observable.')
  } finally {
    record.restoredSettings = await historyAction('restore').catch(error => ({ error: error.message }))
  }
}

async function verifyChrome() {
  const candidates = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
    .map(dir => path.join(dir, 'Google/Chrome/Application/chrome.exe'))
  let exe
  for (const candidate of candidates) {
    try { await fs.access(candidate); exe = candidate; break } catch {}
  }
  assert.ok(exe, 'A real Chrome installation is required on the test runner')
  const html = path.join(evidence, 'dictation-chrome.html')
  const profile = await fs.mkdtemp(path.join(process.env.RUNNER_TEMP, 'dictation-chrome-profile-'))
  await fs.writeFile(html, '<!doctype html><meta charset="utf-8"><title>Forsion QA Dictation</title>' +
    '<style>label{display:block;position:relative;margin:80px 0 45px 40px}input{width:280px;height:68px;display:block}</style>' +
    '<label>QA ordinary text<input id="ordinary"></label><label>QA password<input id="password" type="password"></label>')
  const url = pathToFileURL(html).href
  const browser = spawn(exe, [
    '--user-data-dir=' + profile, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-features=ChromeWhatsNewUI',
    '--enable-logging=stderr', '--new-window', url,
  ], { windowsHide: false, stdio: ['ignore', 'ignore', 'pipe'] })
  let browserLog = ''
  browser.stderr.setEncoding('utf8').on('data', line => { browserLog = (browserLog + line).slice(-4000) })
  let socket
  let driver
  try {
    await new Promise((resolve, reject) => { browser.once('spawn', resolve); browser.once('error', reject) })
    const ps = (args) => promisify(execFile)(windowsPowerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA',
      '-ExecutionPolicy', 'Bypass', ...args], { windowsHide: true, timeout: 15000 }).then(r => r.stdout.trim())
    async function until(read, predicate, reason, timeout = 16000) {
      const end = Date.now() + timeout
      let last
      do {
        last = await read()
        if (predicate(last)) return last
        await delay(140)
      } while (Date.now() < end)
      throw Error(reason + ': ' + JSON.stringify(last))
    }
    const window = await until(() => ps(['-Command', '$p=Get-Process -Id ' + browser.pid +
      ' -ErrorAction SilentlyContinue; if ($p) { $p.MainWindowHandle.ToInt64() }']).then(Number),
    hwnd => hwnd > 0, 'The dedicated Chrome process never opened its native window', 45000)
    const target = { pid: browser.pid, window }
    const inspect = (action, extra = []) => ps(['-File', path.join(__dirname, 'lib/dictation-chrome-fixture.ps1'),
      '-BrowserPid', String(browser.pid), '-BrowserWindow', String(window), '-Action', action, ...extra]).then(JSON.parse)
    const port = await until(() => fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')
      .then(text => Number(text.split('\n')[0])).catch(() => 0), n => n > 0, 'Chrome did not open its local debugger')
    const debugUrl = 'http://127.0.0.1:' + port + '/json/list'
    const page = await until(() => fetch(debugUrl).then(r => r.json()).then(pages => pages.find(page => page.url === url))
      .catch(() => null), Boolean, 'The isolated page did not load')
    socket = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject) })
    let sequence = 0
    function cdp(method, params = {}) {
      const id = ++sequence
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { socket.removeEventListener('message', receive); reject(Error(method + ' timed out')) }, 7000)
        function receive(event) {
          const response = JSON.parse(event.data)
          if (response.id !== id) return
          socket.removeEventListener('message', receive)
          clearTimeout(timeout)
          if (response.error) reject(Error(JSON.stringify(response.error)))
          else resolve(response.result)
        }
        socket.addEventListener('message', receive)
        socket.send(JSON.stringify({ id, method, params }))
      })
    }
    const readDom = (expression) => cdp('Runtime.evaluate', { expression, returnByValue: true }).then(r => r.result.value)
    async function focusContent(id, name) {
      const { x, y } = await readDom(`(() => {
        const field = document.getElementById(${JSON.stringify(id)})
        field.scrollIntoView({block:'center'})
        const rect = field.getBoundingClientRect()
        return {
          x: Math.round((rect.left + rect.width/2)*devicePixelRatio),
          y: Math.round((rect.top + rect.height/2 + outerHeight - innerHeight - 8)*devicePixelRatio),
        }
      })()`)
      await inspect('content', ['-X', String(x), '-Y', String(y)])
      await until(() => readDom('document.activeElement.id'), active => active === id,
        'The native click must focus the specified fixture element')
      return until(() => inspect('read'), state => state.name === name || (id === 'password' && state.password),
        'The focused field was not visible to native accessibility')
    }
    await inspect('activate')
    driver = await rawWorker()
    await runCase('native dictation pastes into the Chrome address bar and restores the clipboard', async () => {
      const focused = await inspect('address')
      assert.equal(focused.control, 'ControlType.Edit')
      assert.equal(focused.password, false)
      await provider('text', 'provider.seed')
      const before = await nativeContents()
      const marker = 'Forsion QA address 172'
      assert.deepEqual((await driver.call({ op: 'front' })).front, target)
      const response = await driver.call({ op: 'insert', target, text: marker, quiet: 0.08, maxWait: 2, deadline: Date.now() + 12000 })
      const after = await inspect('read')
      artifacts.push({ mode: 'chrome-address', focused, response, after })
      assert.equal(response.outcome, 'pasted')
      assert.equal(after.value, marker)
      assert.equal((await nativeContents()).text, before.text)
    })
    for (const clipboard of ['text', 'empty']) {
      await runCase('native dictation pastes into a Chrome web field and restores the ' + clipboard + ' clipboard', async () => {
        await readDom("document.querySelector('#ordinary').value = ''; true")
        const field = await focusContent('ordinary', 'QA ordinary text')
        assert.equal(field.password, false)
        await provider(clipboard, 'provider.seed')
        const before = await nativeContents()
        assert.equal(before.text, clipboard === 'empty' ? '' : prior)
        const response = await driver.call({ op: 'insert', target, text: transcript, quiet: 0.08, maxWait: 2, deadline: Date.now() + 12000 })
        const text = await readDom("document.querySelector('#ordinary').value")
        const after = await nativeContents()
        artifacts.push({ mode: 'chrome-web-' + clipboard, before, response, text, after })
        assert.equal(response.outcome, 'pasted')
        assert.equal(text, transcript)
        assert.equal(after.text, before.text)
      })
    }
    await runCase('native dictation refuses the actual Chrome password field without writing to the clipboard', async () => {
      const password = await focusContent('password', 'QA password')
      assert.equal(password.password, true)
      await provider('text', 'provider.seed')
      const before = await nativeContents()
      const response = await driver.call({ op: 'insert', target, text: transcript, quiet: 0.08, maxWait: 2, deadline: Date.now() + 12000 })
      const text = await readDom("document.querySelector('#password').value")
      artifacts.push({ mode: 'chrome-password', field: password.control, response, passwordUntouched: text === '' })
      assert.equal(response.outcome, 'secure-field')
      assert.equal(text, '')
      assert.equal((await nativeContents()).sequence, before.sequence)
    })
  } finally {
    await write('chrome-fixture.log', browserLog)
    driver?.close()
    socket?.close()
    if (browser.pid && browser.exitCode === null) browser.kill()
  }
}

async function verifyVSCode() {
  const exe = process.env.FORSION_QA_CODE_EXE
  assert.ok(exe && path.isAbsolute(exe), 'The runner must provide the verified VS Code executable')
  const temporary = await fs.mkdtemp(path.join(process.env.RUNNER_TEMP, 'dictation-vscode-'))
  const profile = path.join(temporary, 'profile')
  const file = path.join(temporary, 'forsion-dictation-caret.txt')
  const base = 'line above\nprefix [] suffix\nline below\n'
  const spoken = '\u539f\u751f\u8bed\u97f3\uff0c\u4f60\u597d\uff01 \ud83c\udf89'
  const expected = base.replace('[]', '[' + spoken + ']')
  await fs.mkdir(path.join(profile, 'User'), { recursive: true })
  await fs.writeFile(path.join(profile, 'User', 'settings.json'), JSON.stringify({
    'files.autoSave': 'afterDelay', 'files.autoSaveDelay': 240, 'workbench.startupEditor': 'none',
    'security.workspace.trust.enabled': false, 'telemetry.telemetryLevel': 'off',
  }))
  await fs.writeFile(file, base)
  const code = spawn(exe, [
    '--new-window', '--user-data-dir=' + profile, '--extensions-dir=' + path.join(temporary, 'extensions'),
    '--disable-extensions', '--skip-add-to-recently-opened', '--skip-release-notes', '--skip-welcome',
    '--goto', file + ':2:9',
  ], { windowsHide: false, stdio: ['ignore', 'ignore', 'pipe'] })
  let appLog = ''
  code.stderr.setEncoding('utf8').on('data', data => { appLog = (appLog + data).slice(-5000) })
  let worker
  let inspect
  const record = { mode: 'vscode-editor', beforeDocument: base, expected }
  artifacts.push(record)
  try {
    await new Promise((resolve, reject) => { code.once('spawn', resolve); code.once('error', reject) })
    const ps = args => promisify(execFile)(windowsPowerShell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', ...args,
    ], { windowsHide: true, timeout: 15000 }).then(r => r.stdout.trim())
    const end = Date.now() + 45000
    let window
    do {
      window = Number(await ps(['-Command', '$p=Get-Process -Id ' + code.pid +
        " -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowTitle -like '*forsion-dictation-caret.txt*') { $p.MainWindowHandle.ToInt64() }"]))
      if (window > 0) break
      await delay(190)
    } while (Date.now() < end)
    assert.ok(window > 0, 'VS Code did not open the isolated editor document')
    const target = { pid: code.pid, window }
    inspect = (action, args = []) => ps(['-File', path.join(__dirname, 'lib/dictation-chrome-fixture.ps1'),
      '-BrowserPid', String(code.pid), '-BrowserWindow', String(window), '-Action', action, ...args]).then(JSON.parse)
    record.activation = await inspect('activate')
    record.focused = await inspect('read')
    assert.equal(record.focused.password, false)
    await provider('text', 'provider.seed')
    record.clipboardBefore = await nativeContents()
    assert.equal(record.clipboardBefore.text, prior)
    worker = await rawWorker()
    assert.deepEqual((await worker.call({ op: 'front' })).front, target)
    record.response = await worker.call({ op: 'insert', target, text: spoken, quiet: 0.08, maxWait: 2, deadline: Date.now() + 12000 })
    if (record.response.outcome === 'pasted') {
      const end = Date.now() + 5500
      while (Date.now() < end && await fs.readFile(file, 'utf8') === base) await delay(120)
    }
    record.actual = await fs.readFile(file, 'utf8')
    record.clipboardAfter = await nativeContents()
    record.foregroundAfter = (await worker.call({ op: 'front' })).front
    assert.equal(record.response.outcome, 'pasted', JSON.stringify(record))
    assert.equal(record.actual, expected)
    assert.equal(record.clipboardAfter.text, prior)
    assert.deepEqual(record.foregroundAfter, target)
  } finally {
    if (inspect) {
      try {
        await inspect('capture', ['-Screenshot', path.join(evidence, 'vscode-after.png')])
      } catch (error) {
        record.screenshotError = error.message
      }
    }
    worker?.close()
    if (code.pid && code.exitCode === null) code.kill()
    await write('vscode-fixture.log', appLog)
  }
}

async function main() {
  await fs.mkdir(evidence, { recursive: true })
  const editor = launch(['-File', path.join(__dirname, 'lib/dictation-test-editor.ps1'), evidence])
  const owner = launch(['-File', path.join(__dirname, 'lib/dictation-clipboard-owner.ps1'), evidence])
  for (const proc of [editor, owner]) proc.stderr.pipe(process.stderr, { end: false })
  let driver
  try {
    await receipt('editor.json', true)
    await receipt('provider.ready')
    if (historyMode) {
      await runCase('real Windows history shows eligible insertion and excludes protected insertion', verifyHistory)
      if (failures.length) process.exitCode = 1
      return
    }
    if (process.argv[3] === 'vscode') {
      await runCase('native dictation inserts at the exact caret in VS Code and restores the clipboard', verifyVSCode)
      if (failures.length) process.exitCode = 1
      return
    }
    if (chromeMode) {
      await runCase('open and examine the disposable Chrome profile', verifyChrome)
      if (failures.length) process.exitCode = 1
      return
    }
    driver = await rawWorker({ inspectBitmap: true })

    async function stage(mode, providerCommand, availableMs = 15000, originalText = prior) {
      const target = (await editorStatus('seed')).target
      await remove('provider.render')
      await remove('provider.rendered')
      const seeded = Number(await provider(providerCommand, 'provider.seed'))
      const before = await nativeContents()
      const dibBefore = await read('provider.dib-bytes').catch(() => '')
      assert.equal(before.text, originalText)
      assert.deepEqual((await driver.call({ op: 'front' })).front, target)
      const sentAt = Date.now()
      const result = await driver.call({ op: 'insert', target, text: transcript, quiet: 0.08, maxWait: 2, deadline: sentAt + availableMs })
      const elapsed = Date.now() - sentAt
      const after = await nativeContents()
      const dibAfter = await read('provider.dib-bytes').catch(() => '')
      const editorAfter = await editorStatus('inspect')
      const rendering = await read('provider.render').catch(() => '')
      const rendered = await read('provider.rendered').catch(() => '')
      const data = { mode, target, seeded, before, result, after, editor: editorAfter.text, elapsed, sentAt, rendering, rendered, availableMs,
        formatTypes: driver.getDiagnostics(), dibBefore, dibAfter }
      artifacts.push(data)
      return data
    }

    await runCase('unreadable native HBITMAP leaves the original image and text intact', async () => {
      const data = await stage('bitmap', 'bitmap')
      assert.deepEqual({ type: data.before.type, pixels: data.before.pixels }, { type: 7, pixels: 'FFFF0000:FF00FF00' })
      assert.equal(data.editor, '')
      assert.deepEqual(data.result, { outcome: 'paste-failed', detail: 'clipboard not fully readable' })
      assert.equal(data.after.sequence, data.before.sequence)
      assert.equal(data.after.type, 7)
      assert.equal(data.after.pixels, data.before.pixels)
      assert.equal(data.after.text, prior)
      assert.match(data.before.dibHash, /^[0-9A-F]{64}$/)
      assert.equal(data.after.dibHash, data.before.dibHash)
    })

    await runCase('explicit native DIB bytes survive Ctrl+V and clipboard restore', async () => {
      const data = await stage('dib', 'dib')
      assert.match(data.before.dibHash, /^[0-9A-F]{64}$/)
      assert.equal(data.editor, transcript)
      assert.deepEqual(data.result, { outcome: 'pasted', restored: true })
      assert.equal(data.after.dibHash, data.before.dibHash)
      assert.equal(data.after.text, prior)
    })

    await runCase('a WinForms clipboard image survives Ctrl+V and clipboard restore', async () => {
      const data = await stage('winforms', 'winforms', 15000, '')
      assert.deepEqual({ type: data.before.type, pixels: data.before.pixels }, { type: 7, pixels: 'FFFF0000:FF00FF00' })
      assert.equal(data.editor, transcript)
      assert.deepEqual(data.result, { outcome: 'pasted', restored: true })
      assert.deepEqual({ type: data.after.type, pixels: data.after.pixels }, { type: data.before.type, pixels: data.before.pixels })
    })

    await runCase('the original native Unicode file list survives Ctrl+V and clipboard restore', async () => {
      const data = await stage('filedrop', 'filedrop', 15000, '')
      assert.equal(data.before.files, 'Forsion A.txt;Forsion \u4e2d\u6587.txt')
      assert.equal(data.editor, transcript)
      assert.deepEqual(data.result, { outcome: 'pasted', restored: true })
      assert.equal(data.after.files, data.before.files)
    })

    await runCase('unreadable delayed Windows format offers Copy without writing', async () => {
      const data = await stage('unavailable', 'unavailable')
      assert.equal(data.before.custom, true)
      assert.ok(Number(data.rendering) > 0, JSON.stringify(data))
      assert.match(data.rendered, /^False:/)
      assert.deepEqual(data.result, { outcome: 'paste-failed', detail: 'clipboard not fully readable' })
      assert.equal(data.after.custom, true)
      assert.equal(data.after.sequence, data.before.sequence)
      assert.equal(data.after.text, prior)
      assert.equal(data.editor, '')
    })

    await runCase('real Win32 delayed render outlasts deadline without paste or clipboard overwrite', async () => {
      const data = await stage('deadline', 'delayed 1450', 600)
      assert.equal(data.before.custom, true)
      assert.ok(Number(data.rendering) >= data.sentAt - 100, JSON.stringify(data))
      assert.match(data.rendered, /^True:/)
      assert.ok(data.elapsed >= 1300, JSON.stringify(data))
      assert.equal(data.result.outcome, 'paste-failed')
      assert.ok(['deadline', 'clipboard changed', 'clipboard not fully readable'].includes(data.result.detail), JSON.stringify(data))
      assert.equal(data.after.custom, true)
      assert.equal(data.after.text, prior)
      assert.equal(data.editor, '')
    })

    await runCase('temporarily locked clipboard cannot be misread as empty', async () => {
      const target = (await editorStatus('seed')).target
      const seedSequence = Number(await provider('text', 'provider.seed'))
      const before = await nativeContents()
      assert.equal(before.text, prior)
      const lockDriver = await rawWorker({ coordinateLock: true })
      try {
        assert.deepEqual((await lockDriver.call({ op: 'front' })).front, target)
        await remove('provider.released')
        await remove('provider.unlock')
        const lockedAt = Number(await provider('lock 14500', 'provider.locked'))
        const started = Date.now()
        const result = await lockDriver.call({ op: 'insert', target, text: transcript, quiet: 0.05, maxWait: 2, deadline: started + 18000 })
        const elapsed = Date.now() - started
        await write('provider.unlock', 'driver replied')
        const unlockedAt = Number(await receipt('provider.released'))
        const after = await nativeContents()
        const record = { mode: 'lock', seedSequence, target, before, result, after,
          lockedAt, unlockedAt, elapsed, started, diagnostic: lockDriver.getDiagnostics() }
        artifacts.push(record)
        assert.deepEqual(result, { outcome: 'paste-failed', detail: 'clipboard empty state unverified' })
        assert.equal(after.sequence, before.sequence)
        assert.equal(after.text, prior)
        const editorAfter = await editorStatus('inspect')
        record.editor = editorAfter.text
        assert.equal(editorAfter.text, '')
      } finally {
        await write('provider.unlock', 'clean up')
        lockDriver.close()
      }
    })

    await runCase('a verified empty native clipboard allows Ctrl+V and restores the empty clipboard', async () => {
      const data = await stage('empty', 'empty', 15000, '')
      assert.equal(data.editor, transcript)
      assert.deepEqual(data.result, { outcome: 'pasted', restored: 'empty' })
      assert.equal(data.after.text, '')
      assert.equal(data.after.type, 0)
    })

    await runCase('an ordinarily cleared clipboard lock allows paste after a complete snapshot', async () => {
      const target = (await editorStatus('seed')).target
      await provider('text', 'provider.seed')
      const before = await nativeContents()
      await remove('provider.released')
      await remove('provider.unlock')
      await provider('lock 250', 'provider.locked')
      const result = await driver.call({ op: 'insert', target, text: transcript, quiet: 0.05, maxWait: 2, deadline: Date.now() + 15000 })
      await receipt('provider.released')
      const after = await nativeContents()
      const editor = await editorStatus('inspect')
      artifacts.push({ mode: 'short-lock', before, after, result, editor: editor.text })
      assert.equal(before.text, prior)
      assert.equal(editor.text, transcript)
      assert.deepEqual(result, { outcome: 'pasted', restored: true })
      assert.equal(after.text, prior)
    })

    await runCase('an after-snapshot lock can clear without blocking a genuinely empty clipboard', async () => {
      const target = (await editorStatus('seed')).target
      await provider('empty', 'provider.seed')
      await remove('provider.locked')
      await remove('provider.released')
      await remove('provider.unlock')
      const emptyDriver = await rawWorker({ coordinateEmptyLock: true })
      try {
        const result = await emptyDriver.call({ op: 'insert', target, text: transcript, quiet: 0.05, maxWait: 2, deadline: Date.now() + 15000 })
        const started = Number(await receipt('provider.locked'))
        const released = Number(await receipt('provider.released'))
        const after = await nativeContents()
        const editor = await editorStatus('inspect')
        const diagnostic = emptyDriver.getDiagnostics()
        artifacts.push({ mode: 'empty-lock', started, released, after, result, editor: editor.text, diagnostic })
        assert.ok(released - started >= 120)
        assert.ok(diagnostic.some(line => line.includes('attempt 0 returned null: True')), JSON.stringify(diagnostic))
        assert.deepEqual(result, { outcome: 'pasted', restored: 'empty' })
        assert.equal(editor.text, transcript)
        assert.equal(after.text, '')
      } finally { emptyDriver.close() }
    })
  } finally {
    await write('clipboard-results.json', JSON.stringify({ artifacts, failures }, null, 2))
    driver?.close()
    try {
      await write('provider.request', 'stop')
      await write('close.request', '')
      await delay(700)
    } finally {
      if (owner.exitCode === null) owner.kill()
      if (editor.exitCode === null) editor.kill()
    }
  }
  if (failures.length) process.exitCode = 1
}

main().catch(error => { console.error(error.stack); process.exitCode = 1 })
