const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { pathToFileURL } = require('node:url')
const { setTimeout: delay } = require('node:timers/promises')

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

async function rawWorker() {
  const worker = path.join(evidence, 'worker.mts')
  await fs.copyFile(path.join(__dirname, '../electron/dictation/winDriver.ts'), worker)
  const { WIN_DRIVER_SCRIPT } = await import(pathToFileURL(worker).href)
  const child = launch(['-EncodedCommand', Buffer.from(WIN_DRIVER_SCRIPT, 'utf16le').toString('base64')])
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
    close() { child.kill() },
  }
}

async function provider(command, output) {
  await remove(output)
  await write('provider.request', command)
  return receipt(output)
}

async function nativeContents() {
  const [text, type, pixels, custom, sequence] = (await provider('read', 'provider.read')).split('|')
  return { text, type: Number(type), pixels, custom: custom === 'True', sequence: Number(sequence) }
}

async function editorStatus(mode) {
  await remove(mode + '.json')
  await write(mode + '.request', '')
  const state = await receipt(mode + '.json', true)
  assert.equal(state.error, undefined)
  assert.equal(state.foreground, true)
  assert.equal(state.focused, true)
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

async function main() {
  await fs.mkdir(evidence, { recursive: true })
  const editor = launch(['-File', path.join(__dirname, 'lib/dictation-test-editor.ps1'), evidence])
  const owner = launch(['-File', path.join(__dirname, 'lib/dictation-clipboard-owner.ps1'), evidence])
  for (const proc of [editor, owner]) proc.stderr.pipe(process.stderr, { end: false })
  let driver
  try {
    await receipt('editor.json', true)
    await receipt('provider.ready')
    driver = await rawWorker()

    async function stage(mode, providerCommand, availableMs = 15000) {
      const target = (await editorStatus('seed')).target
      await remove('provider.render')
      await remove('provider.rendered')
      const seeded = Number(await provider(providerCommand, 'provider.seed'))
      const before = await nativeContents()
      assert.equal(before.text, prior)
      assert.deepEqual((await driver.call({ op: 'front' })).front, target)
      const sentAt = Date.now()
      const result = await driver.call({ op: 'insert', target, text: transcript, quiet: 0.08, maxWait: 2, deadline: sentAt + availableMs })
      const elapsed = Date.now() - sentAt
      const after = await nativeContents()
      const editorAfter = await editorStatus('read')
      const rendering = await read('provider.render').catch(() => '')
      const rendered = await read('provider.rendered').catch(() => '')
      const data = { mode, target, seeded, before, result, after, editor: editorAfter.text, elapsed, sentAt, rendering, rendered, availableMs }
      artifacts.push(data)
      return data
    }

    await runCase('native HBITMAP survives Ctrl+V and clipboard restore', async () => {
      const data = await stage('bitmap', 'bitmap')
      assert.deepEqual({ type: data.before.type, pixels: data.before.pixels }, { type: 7, pixels: 'FFFF0000:FF00FF00' })
      assert.equal(data.editor, transcript)
      assert.deepEqual(data.result, { outcome: 'pasted', restored: true })
      assert.equal(data.after.type, 7)
      assert.equal(data.after.pixels, data.before.pixels)
      assert.equal(data.after.text, prior)
    })

    await runCase('unreadable delayed Windows format offers Copy without writing', async () => {
      const data = await stage('unavailable', 'unavailable')
      assert.equal(data.before.custom, true)
      assert.ok(Number(data.rendering) >= data.sentAt, JSON.stringify(data))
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
      assert.ok(Number(data.rendering) >= data.sentAt, JSON.stringify(data))
      assert.match(data.rendered, /^True:/)
      assert.ok(data.elapsed >= 1300, JSON.stringify(data))
      assert.equal(data.result.outcome, 'paste-failed')
      assert.ok(['deadline', 'clipboard changed', 'clipboard not fully readable'].includes(data.result.detail), JSON.stringify(data))
      assert.equal(data.after.custom, true)
      assert.equal(data.after.text, prior)
      assert.equal(data.editor, '')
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
