/** Real managed engine, built renderer and main process. The only simulated decision is
 * the native dialog response. The client_cmd handshake is covered separately by Vitest and live. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const JSZip = require('jszip')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.join(__dirname, '..')

async function main() {
  const asset = fs.readdirSync(path.join(ROOT, 'out/renderer/assets')).find(name => /^localPluginZip-.*\.js$/.test(name))
  assert(asset, 'Build desktop first')
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-local-zip-'))
  const home = path.join(temp, 'home'), ud = path.join(temp, 'user-data'), file = path.join(temp, 'reading-log.zip')
  const dest = path.join(home, 'plugins', 'reading-log')
  const zip = new JSZip()
  zip.file('pkg/manifest.json', JSON.stringify({ id: 'reading-log', name: 'Reading Log', apiVersion: 1, main: 'main.js', version: '0.3.0' }))
  zip.file('pkg/main.js', 'window.zipStarts = (window.zipStarts || 0) + 1')
  zip.file('pkg/tangu-plugins/sync/tangu-plugin.json', JSON.stringify({ id: 'reading-sync', name: 'Reading Sync', apiVersion: 1, entry: 'index.mjs', version: '0.3.0' }))
  zip.file('pkg/tangu-plugins/sync/index.mjs', 'export default { activate() {} }')
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
  fs.mkdirSync(home)
  for (const dir of [ud, ud + '-dev']) {
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'managed', cloudUrl: 'http://127.0.0.1:9', unitHostEnabled: false }))
  }
  const env = { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: 'http://127.0.0.1:9', FORSION_WORKSPACE_DIR: path.join(temp, 'workspace'),
    PI_CU_SOCKET_PATH: path.join(temp, 'bridge.sock'), TANGU_HARNESS_QUIET: '1' }
  delete env.TANGU_BACKEND_URL
  let app
  try {
    app = await electron.launch({ args: [`--user-data-dir=${ud}`, '--lang=zh-CN', ROOT], cwd: ROOT, env, timeout: 60000 })
    const win = await app.firstWindow()
    win.setDefaultTimeout(30000)
    win.on('pageerror', e => console.error(e.message))
    await win.waitForSelector('#root', { state: 'attached' })
    assert(await skipOnboarding(win, 30000))
    await win.waitForSelector('.rb')
    const end = Date.now() + 60000
    while (!await win.evaluate(async () => (await window.tangu.backendStatus()).state === 'ready')) {
      assert(Date.now() < end, 'Managed engine did not become ready')
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    await app.evaluate(({ dialog }) => {
      globalThis.zipDialogs = []
      const original = dialog.showMessageBox
      dialog.showMessageBox = async (parent, box) => {
        if (!box?.message?.includes('reading-log')) return original.call(dialog, parent, box)
        globalThis.zipDialogs.push({ cancel: box.cancelId, first: box.defaultId, engines: box.detail.includes('reading-sync'), source: box.detail.includes('reading-log.zip') })
        return { response: globalThis.zipDialogs.length === 1 ? 0 : 1 }
      }
    })
    const install = () => win.evaluate(async ({ asset, file }) => {
      const deadline = Date.now() + 30000
      const result = await window.tangu.pluginSandbox.installZip(file, 'test-run', deadline)
      if (!result.ok) return result
      const { activateLocalZip } = await import(new URL('./assets/' + asset, location.href).href)
      return activateLocalZip(result, deadline)
    }, { asset, file })
    assert.deepEqual(await install(), { ok: false, code: 'declined' })
    assert(!fs.existsSync(dest))
    console.log('PASS cancel before publishing')
    for (const reused of [false, true]) {
      const report = await install()
      console.log('runtime check', report)
      assert.deepEqual(report, { id: 'reading-log', version: '0.3.0', reused, desktop: 'running', engine: [{ id: 'reading-sync', state: 'active' }] })
      assert.equal(await win.evaluate(() => window.zipStarts), reused ? 2 : 1)
    }
    if (process.env.SHOT_DIR) {
      const next = app.waitForEvent('window', { timeout: 15000 })
      await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'amadeus-plugins' } }))
      const settings = await next
      await settings.getByRole('button', { name: /^(已安装插件|Installed plugins)$/i }).click({ timeout: 15000 })
      const row = settings.getByText('Reading Log', { exact: true }).first()
      await row.waitFor({ timeout: 15000 })
      await row.scrollIntoViewIfNeeded()
      fs.mkdirSync(process.env.SHOT_DIR, { recursive: true })
      await settings.screenshot({ path: path.join(process.env.SHOT_DIR, 'plugin-zip.png') })
      await settings.close()
    }
    const main = path.join(dest, 'main.js')
    fs.appendFileSync(main, '\n// keep this')
    assert.deepEqual(await install(), { ok: false, code: 'conflict' })
    assert(fs.readFileSync(main, 'utf8').endsWith('// keep this'))
    const dialogs = await app.evaluate(() => globalThis.zipDialogs)
    assert.equal(dialogs.length, 3)
    assert(dialogs.every(d => d.first === 0 && d.cancel === 0 && d.engines && d.source))
    console.log('PASS new, reuse and conflict, both runtimes verified')
  } finally {
    if (app) await app.close()
    fs.rmSync(temp, { force: true, recursive: true })
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
