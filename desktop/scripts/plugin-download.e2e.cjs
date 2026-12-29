/** Real Electron + real network + isolated vaults: ctx.net.download from a plugin, through preload to the file on disk.
 *  The unit tests use a fake transport; this covers what they cannot: progress callbacks across the context bridge,
 *  a real redirect to another host, a real vault switch and page reload while data is arriving.
 *  A local server cannot stand in: the host refuses private addresses. Needs access to github.com (114 MB, twice in part).
 *  Run after npm run build: node scripts/plugin-download.e2e.cjs */
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.join(__dirname, '..')
const FILE = 'https://github.com/electron/electron/releases/download/v40.8.0/electron-v40.8.0-darwin-arm64.zip'
const SIZE = 114266996
// Electron v40.8.0 SHASUMS256.txt, electron-v40.8.0-darwin-arm64.zip.
const SHA256 = 'cfdc1c4555b0c26037cdd3d41ebf47fcfbd9396c1e6dec508b6dda917c2560dd'
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-plugin-download-')))
const vault = path.join(home, 'vault'), other = path.join(home, 'other')
const userData = path.join(home, 'userdata')
const plugin = path.join(home, 'plugins/download-probe')
for (const d of [vault, other, plugin, `${userData}-dev`]) fs.mkdirSync(d, { recursive: true })
fs.writeFileSync(path.join(vault, 'Start.md'), '# Start\n')
fs.writeFileSync(path.join(other, 'Other.md'), '# Other\n')
fs.writeFileSync(path.join(plugin, 'manifest.json'), JSON.stringify({ id: 'download-probe', name: 'Download probe', version: '1.0.0', minAppVersion: '0.0.1', description: 'e2e probe', network: ['github.com', '*.githubusercontent.com'] }))
fs.writeFileSync(path.join(plugin, 'main.js'), `
window.__dl = { net: ctx.net, start(key, url, path, max) {
  const run = window.__dl[key] = { events: [], ctl: new AbortController(), result: null }
  ctx.net.download(url, path, { signal: run.ctl.signal, maxBytes: max, onProgress: (p) => run.events.push(p) }).then(
    (value) => { run.result = { value } }, (e) => {
      // Redirect errors can contain signed URLs. Keep only the network code.
      const network = String(e.message).match(/\\b(?:EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH)\\b/)?.[0]
      run.result = { name: e.name, code: e.code, status: e.status, network }
    })
} }
`)
fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault, vaults: [{ root: vault }, { root: other }] }))
/** Everything in a vault, hidden files included; the app's own .amadeus folder aside. */
const files = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith('.amadeus') && f !== '.DS_Store').sort()
async function until(what, predicate, ms = 15000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const v = await Promise.resolve().then(predicate).catch(() => null)
    if (v) return v
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out: ${what}`)
}
let passed = 0
const check = (name, ok, detail) => { assert.ok(ok, `${name}${detail === undefined ? '' : ': ' + JSON.stringify(detail)}`); passed++; console.log(`PASS ${name}`) }

async function main() {
  assert.ok(fs.existsSync(path.join(ROOT, 'out/main/main.js')), 'Run npm run build first')
  const stub = await startStubEngine()
  let app
  try {
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=en-US', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    const win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 40000 })
    await skipOnboarding(win)
    const ready = () => until('the plugin is loaded and the vault is open', () => win.evaluate(() => typeof window.__dl?.net?.download === 'function'), 40000)
    const start = (key, url, to, max) => win.evaluate((a) => window.__dl.start(...a), [key, url, to, max])
    const run = (key) => win.evaluate((k) => ({ events: window.__dl[k].events, result: window.__dl[k].result }), key)
    const done = (key, ms) => until(`${key} settles`, async () => (await run(key)).result, ms)
    const flowing = async (key) => {
      const { events, result } = await until(`${key} receives data`, async () => {
        const state = await run(key)
        return state.events.length > 1 || state.result ? state : null
      }, 60000)
      if (result) {
        const reason = result.value ? 'already finished' : result.code || result.name || 'failed'
        const detail = result.status ? `HTTP ${result.status}` : result.network
        assert.fail(`${key}: ${reason}${detail ? ` (${detail})` : ''} before the in-flight check, ${events.length} progress events`)
      }
    }
    const temps = (dir) => files(dir).filter((f) => f.includes('.tmp-'))
    await ready()

    const rss = () => app.evaluate(() => Math.round(process.memoryUsage().rss / 1048576))
    const before = await rss()
    let peak = before
    await start('full', FILE, 'Files/deep/electron.zip')
    await flowing('full')
    check('while it runs there is a hidden temporary file and nothing at the target', temps(vault).length === 1 && !fs.existsSync(path.join(vault, 'Files')), files(vault))
    const full = await until('the full download', async () => { peak = Math.max(peak, await rss()); return (await run('full')).result }, 15 * 60000)
    const { events } = await run('full')
    check('it resolves with path, size and type', full.value?.path === 'Files/deep/electron.zip' && full.value.bytes === SIZE && typeof full.value.contentType === 'string', full)
    check('progress grows up to the full size', events.length > 2 && events.every((e, i) => e.total === SIZE && (!i || e.bytes >= events[i - 1].bytes)) && events.at(-1).bytes === SIZE, events.slice(-2))
    const hash = createHash('sha256')
    for await (const chunk of fs.createReadStream(path.join(vault, 'Files/deep/electron.zip'))) hash.update(chunk)
    const digest = hash.digest('hex')
    check('the archive matches Electron’s published SHA-256 and no temporary file is left', digest === SHA256 && temps(vault).length === 0, digest)
    console.log(`INFO main process memory ${before} MB before, ${peak} MB at most`)
    check('the file is not collected in memory', peak - before < 90, { before, peak })

    await start('again', FILE, 'Files/deep/electron.zip')
    check('the same path again: net_exists', (await done('again')).code === 'net_exists')
    await start('missing', 'https://github.com/electron/electron/releases/download/v0.0.0/none.zip', 'none.zip')
    const missing = await done('missing', 60000)
    check('HTTP 404: net_failed with the status', missing.code === 'net_failed' && missing.status === 404, missing)
    await start('undeclared', 'https://registry.npmjs.org/left-pad', 'x.json')
    check('a host outside the manifest: refused', (await done('undeclared')).code === 'net_domain_not_declared')
    await start('large', FILE, 'large.zip', 1000)
    check('over maxBytes: refused', (await done('large', 60000)).code === 'net_too_large')

    const clean = files(vault)
    await start('cancel', FILE, 'New/cancelled.zip')
    await flowing('cancel')
    await win.evaluate(() => window.__dl.cancel.ctl.abort())
    check('abort: AbortError', (await done('cancel')).name === 'AbortError')
    check('abort leaves nothing behind', JSON.stringify(files(vault)) === JSON.stringify(clean), files(vault))

    await start('reload', FILE, 'New/reloaded.zip')
    await flowing('reload')
    await win.reload({ waitUntil: 'domcontentloaded' })
    await until('the temporary file is gone after a reload', () => temps(vault).length === 0)
    check('reloading the page leaves nothing behind', JSON.stringify(files(vault)) === JSON.stringify(clean), files(vault))
    await ready()

    await start('switch', FILE, 'New/switched.zip')
    await flowing('switch')
    const t = Date.now()
    await win.evaluate((to) => window.amadeus.switchVault(to), other)
    const took = Date.now() - t
    check('switching the vault does not wait for the download', took < 5000, took)
    const switched = await done('switch')
    check('the download stops with net_write_failed', switched.code === 'net_write_failed', switched)
    check('both vaults are clean', JSON.stringify(files(vault)) === JSON.stringify(clean) && JSON.stringify(files(other)) === '["Other.md"]', [files(vault), files(other)])
    console.log(`\n${passed} checks passed`)
  } finally {
    await app?.close().catch(() => {})
    await stub.close?.()
    fs.rmSync(home, { recursive: true, force: true })
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
