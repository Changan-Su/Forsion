/**
 * ctx.net.download on real Windows disks: what plugin-download.e2e.cjs leaves out. Real Electron, real network, isolated vaults.
 *  - a large file into folders that do not exist yet, then the same path again
 *  - stopped half-way: cancel, vault switch, a separate window closed, the main window closed with "quit", the process killed
 *  - what a killed process leaves is removed once it has been untouched for 10 minutes (the check moves its date back)
 *  - names Windows cannot hold, and a path longer than 260 characters
 *  - with --exe=<https URL on github.com>: that file five times, for a disk watched by an antivirus
 * Every check runs even when an earlier one failed. Needs github.com, about 114 MB per completed download.
 *   npm run build && node scripts/windows-plugin-download.check.cjs [--root=E:\] [--exe=https://github.com/...exe]
 * --root puts the vaults on another disk (exFAT, a USB stick); the app's own data stays in the temporary folder.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.resolve(__dirname, '..')
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const RELEASE = 'https://github.com/electron/electron/releases/download/v40.8.0'
const FILE = `${RELEASE}/electron-v40.8.0-darwin-arm64.zip`
const SIZE = 114266996
// Electron v40.8.0 SHASUMS256.txt, electron-v40.8.0-darwin-arm64.zip.
const SHA256 = 'cfdc1c4555b0c26037cdd3d41ebf47fcfbd9396c1e6dec508b6dda917c2560dd'
const SMALL = `${RELEASE}/SHASUMS256.txt`
const STALE_MS = 11 * 60_000

const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-download-win-')))
const base = arg('root') ? fs.mkdtempSync(path.join(arg('root'), 'forsion-download-')) : home
const vault = path.join(base, 'vault'), other = path.join(base, 'other')
const userData = path.join(home, 'userdata')
const plugin = path.join(home, 'plugins/download-probe')
for (const d of [vault, other, plugin, `${userData}-dev`]) fs.mkdirSync(d, { recursive: true })
fs.writeFileSync(path.join(vault, 'Start.md'), '# Start\n')
fs.writeFileSync(path.join(other, 'Other.md'), '# Other\n')
fs.writeFileSync(path.join(plugin, 'manifest.json'), JSON.stringify({ id: 'download-probe', name: 'Download probe', version: '1.0.0', minAppVersion: '0.0.1', description: 'check probe', network: ['github.com', '*.githubusercontent.com'] }))
fs.writeFileSync(path.join(plugin, 'main.js'), `
window.__dl = { net: ctx.net, start(key, url, path) {
  const run = window.__dl[key] = { events: 0, ctl: new AbortController(), result: null }
  ctx.net.download(url, path, { signal: run.ctl.signal, onProgress: () => run.events++ }).then(
    (value) => { run.result = { value } },
    // Redirect errors can contain signed URLs. Keep the code only.
    (e) => { run.result = { name: e.name, code: e.code, status: e.status } })
} }
`)
const configDir = `${userData}-dev`
const openVault = () => fs.writeFileSync(path.join(configDir, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault, vaults: [{ root: vault }, { root: other }] }))
fs.writeFileSync(path.join(configDir, 'tangu-desktop-config.json'), JSON.stringify({ closeAction: 'quit' }))

/** Everything in a vault, hidden files included; the app's own .amadeus folder aside. */
const files = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith('.amadeus')).sort()
const temps = (dir) => files(dir).filter((f) => f.includes('.tmp-'))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function sha(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
async function until(what, predicate, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await Promise.resolve().then(predicate).catch(() => null)
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await delay(50)
  }
}

let passed = 0
const failed = []
async function check(name, run) {
  try { const note = await run(); passed++; console.log(`PASS ${name}${note ? `: ${note}` : ''}`) } catch (e) {
    failed.push(name); console.log(`FAIL ${name}: ${e.message}`)
  }
}

const start = (win, key, url, to) => win.evaluate((a) => window.__dl.start(...a), [key, url, to])
const result = (win, key) => win.evaluate((k) => window.__dl[k].result, key)
const done = (win, key, ms = 60_000) => until(`${key} settles`, () => result(win, key), ms)
const loaded = (win) => until('the plugin is loaded', () => win.evaluate(() => typeof window.__dl?.start === 'function'), 40_000)
const flowing = (win, key) => until(`${key} receives data`, async () => {
  const run = await win.evaluate((k) => ({ events: window.__dl[k].events, result: window.__dl[k].result }), key)
  // Thrown inside until it would only be retried.
  return run.result ? { settled: run.result } : run.events > 1 && run
}, 60_000).then((run) => assert.ok(!run.settled, `${key} settled before it could be stopped: ${JSON.stringify(run.settled)}`))

let stub, app, pid
async function launch() {
  openVault()
  app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=en-US', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
  pid = await app.evaluate(() => process.pid)
  await app.firstWindow()
  // A restored separate window can load before the main window.
  const win = await until('the main window', () => app.windows().find((w) => w.url().includes('index.html') && !w.url().includes('window=')), 40_000)
  await win.waitForSelector('#root', { timeout: 40_000 })
  await skipOnboarding(win, 5000)
  await loaded(win)
  return win
}
async function kill() {
  if (pid && alive(pid)) process.kill(pid, 'SIGKILL')
  await until('the app is gone', () => !alive(pid))
  await delay(1000) // its child processes let go of the files
}

async function main() {
  assert.ok(fs.existsSync(path.join(ROOT, 'out/main/main.js')), 'Run npm run build first')
  stub = await startStubEngine()
  try {
    let win = await launch()
    console.log(`INFO vault ${vault}`)

    await check('a large file into folders that do not exist yet: complete, no temporary file left', async () => {
      await start(win, 'full', FILE, 'Files/a/b/c/electron.zip')
      const r = await done(win, 'full', 15 * 60_000)
      assert.equal(r.value?.path, 'Files/a/b/c/electron.zip', JSON.stringify(r))
      assert.equal(r.value.bytes, SIZE)
      assert.equal(await sha(path.join(vault, r.value.path)), SHA256)
      assert.deepEqual(temps(vault), [])
    })
    await check('the same path again: net_exists, the file is unchanged', async () => {
      await start(win, 'again', FILE, 'Files/a/b/c/electron.zip')
      assert.equal((await done(win, 'again')).code, 'net_exists')
      assert.equal(await sha(path.join(vault, 'Files/a/b/c/electron.zip')), SHA256)
      assert.deepEqual(temps(vault), [])
    })

    // The host is not declared by the plugin: net_bad_request shows the name was refused before any connection.
    for (const name of ['a:b.zip', 'a?.zip', 'New/a:b/c.zip', 'CON.txt', 'New/nul', 'dot.', 'space ', 'New./c.zip']) {
      await check(`refused before connecting: ${JSON.stringify(name)}`, async () => {
        const before = files(vault)
        await start(win, 'name', 'https://registry.npmjs.org/left-pad', name)
        assert.equal((await done(win, 'name')).code, 'net_bad_request')
        assert.deepEqual(files(vault), before)
      })
    }
    await check('a path longer than 260 characters: saved where it says', async () => {
      const rel = `Long/${'d'.repeat(120)}/${'e'.repeat(120)}/${'f'.repeat(60)}.txt`
      await start(win, 'long', SMALL, rel)
      const r = await done(win, 'long')
      assert.equal(r.value?.path, rel, JSON.stringify(r))
      const abs = path.join(vault, ...r.value.path.split('/'))
      assert.equal(fs.statSync(abs).size, r.value.bytes)
      return `${abs.length} characters`
    })

    const clean = files(vault)
    const nothingLeft = () => until('nothing is left behind', () => same(files(vault), clean), 5000)
      .catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(files(vault).filter((f) => !clean.includes(f)))}`) })
    await check('cancel: stops at once, nothing left', async () => {
      await start(win, 'cancel', FILE, 'New/x.zip')
      await flowing(win, 'cancel')
      await win.evaluate(() => window.__dl.cancel.ctl.abort())
      assert.equal((await done(win, 'cancel', 5000)).name, 'AbortError')
      await nothingLeft()
    })
    await check('a separate window closed: its download stops, nothing left', async () => {
      const [extra] = await Promise.all([
        app.waitForEvent('window', { timeout: 20_000 }),
        win.evaluate(() => window.tangu.openDetached([{ type: 'amadeus-editor', params: { notePath: 'Start.md' } }])),
      ])
      await loaded(extra)
      await start(extra, 'closing', FILE, 'New/x.zip')
      await flowing(extra, 'closing')
      assert.equal(temps(vault).length, 1)
      const native = await app.browserWindow(extra)
      await Promise.all([extra.waitForEvent('close'), native.evaluate((w) => w.close())])
      await nothingLeft()
    })
    await check('vault switch: stops, both vaults clean', async () => {
      await start(win, 'switch', FILE, 'New/x.zip')
      await flowing(win, 'switch')
      await win.evaluate((to) => window.amadeus.switchVault(to), other)
      assert.equal((await done(win, 'switch', 5000)).code, 'net_write_failed')
      await nothingLeft()
      assert.deepEqual(files(other), ['Other.md'])
    })
    await kill()

    // The run without a download tells a stuck exit apart from one the download holds up.
    for (const active of [false, true]) await check(`the main window closed with "quit", ${active ? 'while downloading' : 'nothing running'}: the app ends, nothing left`, async () => {
      win = await launch()
      assert.equal((await win.evaluate(() => window.tangu.getConfig())).closeAction, 'quit')
      if (active) {
        await start(win, 'quit', FILE, 'Quit/x.zip')
        await flowing(win, 'quit')
      }
      const native = await app.browserWindow(win)
      const at = Date.now()
      await native.evaluate((w) => { setTimeout(() => w.close(), 0) })
      try { await until('the app ends', () => !alive(pid), 30_000) } catch (e) {
        const now = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => [w.isVisible(), w.webContents.getURL().split('/').pop()])).catch((x) => String(x))
        throw new Error(`${e.message}; windows ${JSON.stringify(now)}; new files ${JSON.stringify(files(vault).filter((f) => !clean.includes(f)))}`)
      }
      const took = Date.now() - at
      await nothingLeft()
      return `${took} ms`
    }).finally(async () => { await kill(); fs.rmSync(path.join(vault, 'Quit'), { recursive: true, force: true }) })

    await check('process killed: at most a temporary file is left, no target folder', async () => {
      win = await launch()
      await start(win, 'killed', FILE, 'New/x.zip')
      await flowing(win, 'killed')
      await kill()
      const extra = files(vault).filter((f) => !clean.includes(f))
      assert.ok(extra.length === 1 && temps(vault).length === 1, JSON.stringify(extra))
    })
    const left = temps(vault)[0]
    const age = (name) => { const t = new Date(Date.now() - STALE_MS); fs.utimesSync(path.join(vault, name), t, t) }
    await check('opening the vault keeps a temporary file that is still recent', async () => {
      assert.ok(left)
      win = await launch()
      await delay(3000)
      assert.deepEqual(temps(vault), [left])
    })
    await check('the next download removes it once it is over 10 minutes old', async () => {
      age(left)
      await start(win, 'sweep', SMALL, 'small.txt')
      const r = await done(win, 'sweep')
      assert.ok(r.value, JSON.stringify(r))
      assert.deepEqual(temps(vault), [])
      fs.rmSync(path.join(vault, 'small.txt'))
    })
    await kill()
    await check('opening the vault removes one over 10 minutes old', async () => {
      const name = '.forsion-download.tmp-1-1-0'
      fs.writeFileSync(path.join(vault, name), 'part')
      age(name)
      win = await launch()
      await nothingLeft()
    })

    const exe = arg('exe')
    if (exe) for (let i = 1; i <= 5; i++) {
      await check(`installer ${i} of 5: saved, no temporary file left`, async () => {
        await start(win, `exe${i}`, exe, `Exe/${i}/setup.exe`)
        const r = await done(win, `exe${i}`, 10 * 60_000)
        assert.ok(r.value, JSON.stringify(r))
        assert.equal(fs.statSync(path.join(vault, r.value.path)).size, r.value.bytes)
        assert.deepEqual(temps(vault), [])
        return `${r.value.bytes} bytes, SHA-256 ${await sha(path.join(vault, r.value.path))}`
      })
    }
    console.log(`\n${passed} passed, ${failed.length} failed`)
    if (failed.length) process.exitCode = 1
  } finally {
    await kill().catch(() => {})
    await stub.close?.()
    for (const d of new Set([base, home])) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
}
// Playwright waits for pipes that child processes of a killed app can hold open.
main().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => process.exit())
