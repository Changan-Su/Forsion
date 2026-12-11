const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

assert.equal(process.platform, 'win32')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.GITHUB_JOB, 'native-plugin')
assert.equal(process.env.GITHUB_WORKFLOW, 'probe-windows-plugin-desktop')

const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
const root = path.resolve(__dirname, '..')
const evidence = path.resolve(process.argv[2])
const text = 'Forsion synthetic transcript'
const nativeType = /Add-Type -TypeDefinition @"\r?\n([\s\S]+?)\r?\n"@/
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const json = (name, value) => fs.writeFile(path.join(evidence, name), JSON.stringify(value, null, 2))
const quote = value => "'" + value.replaceAll("'", "''") + "'"

function integrity() {
  const groups = execFileSync('whoami.exe', ['/groups', '/fo', 'csv', '/nh'], { windowsHide: true, encoding: 'utf8' })
  const label = /\bS-1-16-(\d+)\b/.exec(groups)?.[1]
  if (!label) throw new Error('Windows token integrity SID not present')
  return Number(label)
}

async function receive(name) {
  const expires = Date.now() + 30000
  do {
    try { return JSON.parse(await fs.readFile(path.join(evidence, name), 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
    await delay(100)
  } while (Date.now() < expires)
  throw new Error('Timed out waiting for ' + name)
}

function psCall(script) {
  return execFileSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, encoding: 'utf8', timeout: 20000 })
}

async function writer() {
  const spec = await receive('writer-spec.json')
  const result = { integrity: integrity(), expected: spec.integrity }
  let client
  let workerErrors = ''
  try {
    if (spec.requireLower && result.integrity >= spec.integrity) return
    const { createWinDriver, WIN_DRIVER_SCRIPT } = await import(pathToFileURL(spec.worker).href)
    const workerTemp = await fs.mkdtemp(path.join(evidence, 'worker-temp-'))
    // A deliberately restricted CI token cannot start CodeDOM's compiler.
    // Load the exact worker class compiled by the runner before lowering its
    // token. The clipboard, HWND checks, UIA and key calls all run as the child.
    let script = spec.requireLower ? WIN_DRIVER_SCRIPT.replace(nativeType, 'Add-Type -Path ' + quote(spec.assembly)) : WIN_DRIVER_SCRIPT
    if (spec.unavailable) {
      const lookup = '[ForsionDictation]::HigherIntegrity([uint32]$req.target.pid)'
      assert.ok(script.includes(lookup))
      // Force a real invalid-process error only at the PID lookup seam. Focus and clipboard use the real window.
      script = script.replace(lookup, '[ForsionDictation]::HigherIntegrity([uint32]0)')
    }
    client = createWinDriver(() => {
      const child = spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, env: { ...process.env, TEMP: workerTemp, TMP: workerTemp } })
      child.stderr.setEncoding('utf8').on('data', chunk => { workerErrors = (workerErrors + chunk).slice(-3800) })
      return child
    })
    result.front = await client.front()
    assert.deepEqual(result.front, spec.foreground, 'Windows foreground must match the owned editor process and HWND')
    result.insert = await client.insert({ target: spec.target, text })
  } catch (error) {
    result.error = error.message
    result.workerErrors = workerErrors
  } finally {
    client?.dispose()
    await json('writer.json', result)
  }
}

async function main() {
  if (process.argv[3] === 'writer') return writer()
  const source = path.join(root, 'electron/dictation/winDriver.ts')
  const sourceFile = path.join(evidence, 'worker.mts')
  await fs.mkdir(evidence, { recursive: true })
  await fs.copyFile(source, sourceFile)
  const { WIN_DRIVER_SCRIPT } = await import(pathToFileURL(sourceFile).href)
  const nativeSource = nativeType.exec(WIN_DRIVER_SCRIPT)?.[1]
  assert.ok(nativeSource)
  const code = path.join(evidence, 'bridge.cs')
  const assembly = path.join(evidence, 'bridge.dll')
  await fs.writeFile(code, nativeSource)
  psCall(`$ErrorActionPreference='Stop'; Add-Type -Path ${quote(code)} -OutputAssembly ${quote(assembly)}`)
  const parentIntegrity = integrity()
  const editor = spawn(ps, ['-NoProfile', '-NonInteractive', '-STA', '-File', path.join(__dirname, 'lib/dictation-test-editor.ps1'), evidence],
    { windowsHide: true, stdio: 'inherit' })
  let limitedWriterPid
  const writerArgs = ['--experimental-strip-types', __filename, evidence, 'writer']
  async function run({ lower = false, unavailable = false, switchWindow = false } = {}) {
    for (const name of ['seed.json', 'switch.json', 'read.json', 'writer.json']) await fs.rm(path.join(evidence, name), { force: true })
    await fs.writeFile(path.join(evidence, 'seed.request'), '')
    const before = await receive('seed.json')
    assert.equal(before.error, undefined)
    assert.equal(before.foreground, true, JSON.stringify(before))
    assert.equal(before.focused, true)
    let foreground = before
    if (switchWindow) {
      await fs.writeFile(path.join(evidence, 'switch.request'), '')
      foreground = await receive('switch.json')
      assert.equal(foreground.error, undefined)
      assert.equal(foreground.foreground, true, JSON.stringify(foreground))
      assert.equal(foreground.focused, true)
      assert.equal(foreground.target.pid, before.target.pid)
      assert.notEqual(foreground.target.window, before.target.window)
    }
    await json('writer-spec.json', { target: before.target, foreground: foreground.target, worker: sourceFile, requireLower: lower, integrity: parentIntegrity, assembly, unavailable })
    if (lower) {
      const launcher = path.join(__dirname, 'lib/dictation-limited-writer.ps1')
      limitedWriterPid = Number(psCall(`& ${quote(launcher)} -Node ${quote(process.execPath)} -Script ${quote(__filename)} -Evidence ${quote(evidence)}`).trim())
      assert.ok(Number.isSafeInteger(limitedWriterPid) && limitedWriterPid > 0)
    } else {
      const child = spawn(process.execPath, writerArgs, { windowsHide: true, stdio: 'inherit' })
      child.on('error', error => console.error(error.message))
    }
    const writerResult = await receive('writer.json')
    await fs.writeFile(path.join(evidence, 'read.request'), '')
    const after = await receive('read.json')
    return { before, writer: writerResult, after }
  }
  function confirmEditor(result) {
    assert.equal(result.after.error, undefined)
    assert.equal(result.after.foreground, true, JSON.stringify(result.after))
    assert.equal(result.after.focused, true)
    assert.equal(result.after.clipboard, result.before.clipboard)
    assert.equal(result.after.html, result.before.html)
  }
  try {
    await receive('editor.json')
    const positive = await run()
    await json('equal-integrity.json', positive)
    confirmEditor(positive)
    assert.equal(positive.writer.integrity, parentIntegrity)
    assert.deepEqual(positive.writer.insert, { outcome: 'pasted', restored: true })
    assert.equal(positive.after.text, text)
    console.log('PASS normal Ctrl+V reached the synthetic native editor and restored text and HTML')
    const limited = await run({ lower: true })
    await json('lower-integrity.json', limited)
    confirmEditor(limited)
    if (limited.writer.integrity >= parentIntegrity) {
      throw new Error('Windows did not supply a lower interactive token; no protected-window paste was attempted')
    }
    assert.equal(limited.after.text, '')
    console.log('Lower-integrity readback:', JSON.stringify(limited.writer))
    assert.notEqual(limited.writer.insert?.outcome, 'pasted', 'The unfed native editor must not report successful insertion')
    assert.deepEqual(limited.writer.insert, { outcome: 'paste-failed', detail: 'target has higher integrity' })
    assert.equal(limited.after.clipboardSequence, limited.before.clipboardSequence, 'A refused paste must not write the clipboard')
    console.log('PASS medium integrity refused the elevated editor before any clipboard mutation')
    const unavailable = await run({ unavailable: true })
    await json('unknown-integrity.json', unavailable)
    confirmEditor(unavailable)
    assert.deepEqual(unavailable.writer.insert, { outcome: 'paste-failed', detail: 'target integrity unavailable' })
    assert.equal(unavailable.after.text, '')
    assert.equal(unavailable.after.clipboardSequence, unavailable.before.clipboardSequence)
    console.log('PASS injected integrity lookup error kept clipboard untouched and selected Copy')
    const switched = await run({ switchWindow: true })
    await json('switched-window.json', switched)
    confirmEditor(switched)
    assert.deepEqual(switched.after.target, switched.writer.front)
    assert.deepEqual(switched.writer.insert, { outcome: 'target-changed', detail: 'window' })
    assert.equal(switched.after.text, '')
    assert.equal(switched.after.otherText, '')
    assert.equal(switched.after.clipboardSequence, switched.before.clipboardSequence)
    console.log('PASS genuine foreground change between two windows in one process refused paste')
  } finally {
    if (limitedWriterPid) try { process.kill(limitedWriterPid, 0) } catch { limitedWriterPid = undefined }
    if (limitedWriterPid) try { process.kill(limitedWriterPid) } catch { /* already exited */ }
    await fs.writeFile(path.join(evidence, 'close.request'), '')
    for (let i = 0; i < 20 && editor.exitCode === null; i++) await delay(100)
    if (editor.exitCode === null) editor.kill()
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1 })
