/**
 * Plugin clipboard on real Windows: the watcher, "paste into the last app" and file copies, against another process that
 * writes the clipboard, a real Notepad and a real Explorer paste. Every check runs even when an earlier one failed.
 * ⚠️ Overwrites the clipboard, moves the mouse and types. Run it on a CI or test machine, not on a desktop in use:
 *   node scripts/windows-clipboard.check.cjs --take-over-desktop
 * Not covered: elevated targets, other apps than Notepad, drag and drop, Mini windows, display scaling.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { createInterface } = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const { buildSync } = require('esbuild')
const electron = require('./lib/launch-electron.cjs')
const ROOT = path.resolve(__dirname, '..')

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(check, ms, what) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await delay(100)
  }
}

function startUser() {
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'lib/windows-clipboard-user.ps1')], { windowsHide: true })
  const waiting = new Map()
  let seq = 0
  child.stderr.on('data', (d) => process.stderr.write(d))
  child.on('exit', () => { for (const w of waiting.values()) w.reject(new Error('clipboard user stopped')); waiting.clear() })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line.replace(/^\uFEFF/, ''))
    const w = waiting.get(reply.id)
    waiting.delete(reply.id)
    if (reply.error) w.reject(new Error(reply.error)); else w.resolve(reply)
  })
  const op = (name, args = {}) => new Promise((resolve, reject) => {
    waiting.set(++seq, { resolve, reject })
    child.stdin.write(JSON.stringify({ op: name, marks: [], values: [], hold: 0, ...args, id: seq }) + '\n')
  })
  return { op, stop: () => child.kill() }
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows only')
  if (!process.argv.includes('--take-over-desktop')) throw new Error('This overwrites the clipboard, clicks and types. Pass --take-over-desktop to run it.')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-win-clip-'))
  const bundle = path.join(home, 'clip.cjs')
  buildSync({
    stdin: { contents: "export { createClipboardWatcher } from './clipboard/watcher'; export { createWinPaste } from './clipboard/winPaste'; export { statHostFiles } from './pluginFiles'", resolveDir: path.join(ROOT, 'electron'), loader: 'ts' },
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: bundle,
  })
  const user = startUser()
  const failed = []
  let passed = 0, app, windows, notepad
  const check = async (name, run) => {
    try { const note = await run(); passed++; console.log(`PASS ${name}${note ? ` — ${note}` : ''}`) } catch (e) { failed.push(name); console.log(`FAIL ${name}\n     ${String(e?.message || e).replaceAll('\n', '\n     ')}`) }
  }
  const events = () => app.evaluate(() => globalThis.clipEvents.map(({ png, ...e }) => ({ ...e, ...(png ? { bytes: png.length, png: Buffer.from(png.slice(0, 4)).toString('hex') } : {}) })))
  const clear = () => app.evaluate(() => { globalThis.clipEvents.length = 0 })
  const next = async (type, ms = 15_000) => until(async () => (await events()).find((e) => e.type === type), ms, `a ${type} event; got ${JSON.stringify(await events())}`)
  const watch = (on) => app.evaluate((_e, start) => { if (start) globalThis.clipWatcher.start(); else globalThis.clipWatcher.stop() }, on)
  const workers = async () => (await user.op('children', { pid: windows.pid })).list
  try {
    await user.op('front')
    app = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'userdata')}`, path.join(__dirname, 'fixtures/windows-contracts-main.cjs')], cwd: ROOT, env: { ...process.env, TANGU_HOME: home } })
    await app.firstWindow()
    // The first window plays the Forsion window the user clicks in; `own` is a second one behind it.
    windows = await app.evaluate(({ BrowserWindow }, file) => {
      const m = globalThis.clip = globalThis.__windowsProbeRequire(file)
      globalThis.clipEvents = []
      globalThis.clipLog = []
      globalThis.clipWatcher = m.createClipboardWatcher({ platform: 'win32', onChange: (c) => globalThis.clipEvents.push({ ...c, at: Date.now() }), log: (x) => globalThis.clipLog.push(x) })
      globalThis.clipPaste = m.createWinPaste()
      const own = new BrowserWindow({ x: 520, y: 380, width: 460, height: 300, show: false, title: 'Own second window' })
      own.loadURL('data:text/html,<title>Own second window</title>')
      const front = BrowserWindow.getAllWindows().find((w) => w !== own)
      front.setBounds({ x: 520, y: 40, width: 460, height: 300 })
      front.show()
      const id = (w) => Number(w.getNativeWindowHandle().readBigUInt64LE())
      globalThis.clipOwn = own
      return { front: id(front), own: id(own), pid: process.pid }
    }, bundle)

    await check('the watcher starts, hidden', async () => {
      const t = Date.now()
      await watch(true)
      // `ready` is internal: a copy is reported only by a watcher that is ready, so keep copying until one arrives.
      for (let i = 0; !(await events()).length; i++) { if (Date.now() - t > 60_000) throw new Error('no event within 60s'); await user.op('text', { text: `warm ${i}` }); await delay(700) }
      const [w] = await workers()
      assert.equal(w.window, 0)
      return `first event ${Date.now() - t}ms after start`
    })
    await check('text with Chinese, emoji and several lines', async () => {
      const text = '漢字 中文 🎉 é\r\nsecond line\r\n\tthird'
      await delay(1000); await clear(); await user.op('text', { text })
      assert.equal((await next('text')).text, text)
    })
    await check('one file, then several, with Chinese, spaces and #', async () => {
      const files = ['一 个#.txt', 'b c.txt', '文件夹'].map((n) => path.join(home, n))
      fs.writeFileSync(files[0], 'one'); fs.writeFileSync(files[1], 'two'); fs.mkdirSync(files[2])
      for (const paths of [files.slice(0, 1), files]) { await clear(); await user.op('files', { paths }); assert.deepEqual((await next('files')).paths, paths) }
    })
    await check('a 4K image arrives as PNG', async () => {
      await clear()
      const { at } = await user.op('images', { width: 3840, height: 2160, count: 1, gap: 0 })
      const e = await next('image', 30_000)
      assert.deepEqual([e.png, e.width, e.height], ['89504e47', 3840, 2160])
      return `${e.at - at}ms, ${Math.round(e.bytes / 1024)} KB`
    })
    for (const [mark, value] of [['ExcludeClipboardContentFromMonitorProcessing', 0], ['CanIncludeInClipboardHistory', 0], ['Clipboard Viewer Ignore', 0]]) {
      for (const how of ['text', 'dotnet']) await check(`${mark} = ${value} (${how === 'text' ? 'Win32' : '.NET'}) keeps the content out, 10 times`, async () => {
        await clear()
        for (let i = 0; i < 10; i++) { await user.op(how, { text: `SECRET ${i}`, marks: [mark], values: [value], mark, value }); await delay(1000) }
        const got = await until(async () => { const e = await events(); return e.length >= 10 && e }, 10_000, `10 skips; got ${JSON.stringify(await events())}`)
        assert.ok(!JSON.stringify(got).includes('SECRET'), 'content leaked')
        assert.deepEqual(got.map((e) => `${e.type}:${e.reason}`), Array(10).fill('skipped:concealed'))
      })
    }
    // The list of formats a data object gives comes back short when the clipboard is open elsewhere at that moment.
    await check('marked content stays out while another program keeps opening the clipboard, 60 times', async () => {
      await clear(); await user.op('busy', { ms: 40_000 })
      for (let i = 0; i < 60; i++) { await user.op('text', { text: `SECRET ${i}`, marks: ['CanIncludeInClipboardHistory'], values: [0] }); await delay(600) }
      await delay(6000)
      const got = await events()
      assert.ok(!JSON.stringify(got).includes('SECRET'), 'content leaked')
      const skips = got.filter((e) => e.type === 'skipped' && e.reason === 'concealed').length
      assert.ok(skips >= 30, `only ${skips} copies were noticed`)
      return `${skips} noticed`
    })
    for (const how of ['text', 'dotnet']) await check(`CanIncludeInClipboardHistory = 1 (${how === 'text' ? 'Win32' : '.NET'}) is still reported`, async () => {
      await clear()
      const mark = 'CanIncludeInClipboardHistory'
      await user.op(how, { text: 'plain', marks: [mark], values: [1], mark, value: 1 })
      assert.equal((await next('text')).text, 'plain')
    })
    for (const hold of [3000, 15_000]) await check(`a copy is reported although another program keeps the clipboard open for ${hold / 1000}s`, async () => {
      await clear()
      await user.op('text', { text: `held ${hold}`, hold })
      assert.equal((await next('text', 20_000)).text, `held ${hold}`)
    })
    await check('20 images in a row, one a second', async () => {
      await watch(false); await clear(); await watch(true); await delay(8000)
      await user.op('images', { width: 640, height: 360, count: 20, gap: 1000 })
      await delay(6000)
      const n = (await events()).filter((e) => e.type === 'image').length
      assert.equal(n, 20, `${n} of 20 arrived; log ${JSON.stringify(await app.evaluate(() => globalThis.clipLog))}`)
    })
    await check('the watcher is quiet while nothing is copied', async () => {
      await delay(5000)
      const [a] = await workers(); await delay(30_000); const [b] = await workers()
      assert.equal(a.pid, b.pid)
      return `working set ${b.mb} MB, private ${b.privateMb} MB, CPU ${((b.cpu - a.cpu) / 30 * 100).toFixed(1)}% of one core over 30s`
    })

    const file = path.join(home, 'target.txt')
    fs.writeFileSync(file, 'copied from Notepad 漢字')
    notepad = await user.op('notepad', { file, x: 20, y: 40, w: 460, h: 300 })
    const clickNotepad = async () => assert.equal((await user.op('click', { x: 250, y: 240 })).front, notepad.pid, 'Notepad did not come to the front')
    const clickForsion = async () => assert.equal((await user.op('click', { x: 750, y: 240 })).front, windows.pid, 'the Forsion window did not come to the front')
    const paste = async (text) => {
      if (text) await app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text)
      return app.evaluate((_e, w) => globalThis.clipPaste.pasteLast(w.pid, w.front, globalThis.clipWatcher.lastFront()), windows)
    }
    await check('Ctrl+C in Notepad reports the text and Notepad as the app', async () => {
      await clickNotepad(); await clear()
      await user.op('ctrl', { key: 'A' }); await user.op('ctrl', { key: 'C' })
      const e = await next('text')
      assert.equal(e.text, 'copied from Notepad 漢字')
      assert.equal(e.app.id.toLowerCase(), 'notepad.exe')
      return JSON.stringify(e.app)
    })
    // Store apps are drawn in a window of ApplicationFrameHost.exe, the same one for all of them.
    await check('a copy in a Store app names that app, not the frame around it', async () => {
      await user.op('settings')
      try {
        await delay(6000); await clear()
        await user.op('text', { text: 'copied in Settings' })
        const e = await next('text')
        assert.equal(e.app?.id.toLowerCase(), 'systemsettings.exe')
        return JSON.stringify(e.app)
      } finally { await user.op('settings', { close: true }); await delay(500) }
    })
    await check('paste goes into Notepad and leaves it in front, 5 times', async () => {
      const tries = []
      for (let i = 0; i < 5; i++) {
        const text = `pasted ${i} 漢字\r\nline 2`
        await clickNotepad(); await user.op('ctrl', { key: 'A' }); await clickForsion()
        const t = Date.now(), r = await paste(text), ms = Date.now() - t
        await delay(500)
        const { front } = await user.op('front'), landed = (await user.op('editText', { window: notepad.window })).text === text
        tries.push(`${r.outcome} in ${ms}ms, front ${front === notepad.pid ? 'Notepad' : front === windows.pid ? 'Forsion' : front}, text ${landed ? 'landed' : 'missing'}`)
      }
      assert.ok(tries.every((t) => t.startsWith('pasted') && t.includes('front Notepad') && t.includes('landed')), tries.join('\n'))
      return tries.join('; ')
    })
    await check('with another Forsion window right behind, that window is named instead of pasting', async () => {
      await app.evaluate(() => { globalThis.clipOwn.show() })
      assert.equal((await user.op('click', { x: 750, y: 560 })).front, windows.pid)
      await clickForsion()
      const r = await paste('for the own window')
      assert.deepEqual(r, { outcome: 'self', window: windows.own })
      await app.evaluate(() => { globalThis.clipOwn.hide() })
    })
    // The stacking order at paste time passes over a minimized window; the watcher still knows it was the last one in front.
    await check('the last app was minimized: neither it nor the one behind it gets the text', async () => {
      const otherFile = path.join(home, 'other.txt')
      fs.writeFileSync(otherFile, '')
      const other = await user.op('notepad', { file: otherFile, x: 20, y: 380, w: 460, h: 300 })
      try {
        await user.op('click', { x: 250, y: 580 }); await clickNotepad(); await delay(1000); await clickForsion()
        await user.op('minimize', { window: notepad.window }); await clickForsion()
        const before = (await user.op('editText', { window: notepad.window })).text
        const r = await paste('meant for the minimized app')
        await delay(500)
        assert.equal((await user.op('editText', { window: notepad.window })).text, before)
        assert.equal((await user.op('editText', { window: other.window })).text, '')
        assert.deepEqual(r, { outcome: 'target-changed' })
      } finally { process.kill(other.pid) }
    })
    await check('files put on the clipboard paste in Explorer as real copies, originals stay', async () => {
      const dir = path.join(home, 'pasted'), files = ['一 个#.txt', 'b c.txt'].map((n) => path.join(home, n))
      fs.mkdirSync(dir)
      assert.equal(await app.evaluate((_e, p) => globalThis.clipPaste.copyFiles(p), files), true)
      await user.op('pasteFolder', { dir })
      await until(() => files.every((f) => fs.existsSync(path.join(dir, path.basename(f)))), 10_000, `copies; found ${fs.readdirSync(dir)}`)
      for (const f of files) assert.equal(fs.readFileSync(path.join(dir, path.basename(f)), 'utf8'), fs.readFileSync(f, 'utf8'))
    })
    await check('stat: long and unusual paths are ok, a missing drive is missing, a locked folder is not "missing"', async () => {
      const deep = path.join(home, ...Array(6).fill('長'.repeat(45)))
      fs.mkdirSync(deep, { recursive: true })
      const long = path.join(deep, 'x #.txt'), locked = path.join(home, 'locked'), inside = path.join(locked, 'a.txt')
      fs.writeFileSync(long, 'x'); fs.mkdirSync(locked); fs.writeFileSync(inside, 'x')
      execFileSync('icacls', [locked, '/deny', '*S-1-1-0:(OI)(CI)(F)'])
      try {
        const share = '\\\\127.0.0.1\\no-such-share\\a.txt'
        const got = await app.evaluate((_e, p) => globalThis.clip.statHostFiles(p), [long, path.join(home, '一 个#.txt'), 'Q:\\gone\\a.txt', inside, share])
        const states = got.map((g) => g.state)
        assert.deepEqual(states.slice(0, 3), ['ok', 'ok', 'missing'])
        assert.notEqual(states[3], 'missing')
        return `path length ${long.length}; locked folder: ${states[3]}; missing share: ${states[4]}`
      } finally { execFileSync('icacls', [locked, '/remove:d', '*S-1-1-0']) }
    })
    await check('stopping ends the watcher process', async () => {
      const before = (await workers()).map((w) => w.pid)
      await app.evaluate(() => { globalThis.clipWatcher.stop(); globalThis.clipPaste.dispose() })
      assert.ok(before.length)
      await until(() => !before.some(alive), 5000, `still running: ${before.filter(alive)}`)
    })
    await check('killing Forsion leaves no PowerShell behind', async () => {
      await watch(true)
      await app.evaluate((_e, p) => globalThis.clipPaste.copyFiles(p), [file])
      await delay(8000)
      const pids = (await workers()).map((w) => w.pid)
      assert.equal(pids.length, 2)
      execFileSync('taskkill', ['/F', '/PID', String(windows.pid)])
      app = null
      await until(() => !pids.some(alive), 10_000, `still running: ${pids.filter(alive)}`)
    })
  } finally {
    if (notepad && alive(notepad.pid)) process.kill(notepad.pid)
    if (app) await app.close().catch(() => {})
    user.stop()
    try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch (e) { console.warn(`left ${home}: ${e.message}`) }
  }
  console.log(`${passed}/${passed + failed.length} passed`)
  if (failed.length) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
