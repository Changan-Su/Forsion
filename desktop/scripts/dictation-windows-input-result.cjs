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
    // CodeDOM compiles into the writer's temporary directory. Give each token
    // a directory it creates itself, rather than using the elevated job's temp.
    const workerTemp = await fs.mkdtemp(path.join(evidence, 'worker-temp-'))
    client = createWinDriver(() => {
      const child = spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', Buffer.from(WIN_DRIVER_SCRIPT, 'utf16le').toString('base64')],
      { windowsHide: true, env: { ...process.env, TEMP: workerTemp, TMP: workerTemp } })
      child.stderr.setEncoding('utf8').on('data', chunk => { workerErrors = (workerErrors + chunk).slice(-3800) })
      return child
    })
    result.front = await client.front()
    assert.deepEqual(result.front, spec.target, 'Windows foreground must match the owned editor process and HWND')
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
  const parentIntegrity = integrity()
  const editor = spawn(ps, ['-NoProfile', '-NonInteractive', '-STA', '-File', path.join(__dirname, 'lib/dictation-test-editor.ps1'), evidence],
    { windowsHide: true, stdio: 'inherit' })
  let limitedWriterPid
  const writerArgs = ['--experimental-strip-types', __filename, evidence, 'writer']
  async function run(lower) {
    for (const name of ['seed.json', 'read.json', 'writer.json']) await fs.rm(path.join(evidence, name), { force: true })
    await fs.writeFile(path.join(evidence, 'seed.request'), '')
    const before = await receive('seed.json')
    assert.equal(before.error, undefined)
    assert.equal(before.foreground, true, JSON.stringify(before))
    assert.equal(before.focused, true)
    await json('writer-spec.json', { target: before.target, worker: sourceFile, requireLower: lower, integrity: parentIntegrity })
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
    const positive = await run(false)
    await json('equal-integrity.json', positive)
    confirmEditor(positive)
    assert.equal(positive.writer.integrity, parentIntegrity)
    assert.deepEqual(positive.writer.insert, { outcome: 'pasted', restored: true })
    assert.equal(positive.after.text, text)
    console.log('PASS normal Ctrl+V reached the synthetic native editor and restored text and HTML')
    const limited = await run(true)
    await json('lower-integrity.json', limited)
    confirmEditor(limited)
    if (limited.writer.integrity >= parentIntegrity) {
      throw new Error('Windows did not supply a lower interactive token; no protected-window paste was attempted')
    }
    assert.equal(limited.after.text, '')
    console.log('Lower-integrity readback:', JSON.stringify(limited.writer))
    assert.notEqual(limited.writer.insert?.outcome, 'pasted', 'The unfed native editor must not report successful insertion')
    assert.ok(['paste-failed', 'no-field'].includes(limited.writer.insert?.outcome), JSON.stringify(limited.writer))
  } finally {
    if (limitedWriterPid) try { process.kill(limitedWriterPid, 0) } catch { limitedWriterPid = undefined }
    if (limitedWriterPid) try { process.kill(limitedWriterPid) } catch { /* already exited */ }
    await fs.writeFile(path.join(evidence, 'close.request'), '')
    for (let i = 0; i < 20 && editor.exitCode === null; i++) await delay(100)
    if (editor.exitCode === null) editor.kill()
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1 })
