// Real Electron windows with no hover lead. Run with TANGU_UI=bundle after
// building tangu-agent to include the packaged UI selection and evaluation.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const selectors = { settings: '.settings-nav', market: '.mk-body', space: '.hp-root', view: '.changelog-view' }
const samples = Number(process.env.WINDOW_SAMPLES || 4)
const median = (xs) => {
  xs.sort((a, b) => a - b)
  return (xs[Math.floor((xs.length - 1) / 2)] + xs[Math.floor(xs.length / 2)]) / 2
}

async function measure(warm) {
  const root = path.resolve(__dirname, '..')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-latency-'))
  const data = path.join(home, 'userdata')
  const stub = await startStubEngine({ sessions: [] })
  let app
  try {
    fs.mkdirSync(data + '-dev')
    fs.writeFileSync(path.join(data + '-dev', 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', closeAction: 'tray', backendUrl: stub.url, token: 'panel-test' }))
    app = await electron.launch({ args: [`--user-data-dir=${data}`, '--lang=en-GB', root], cwd: root,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, PI_CU_SOCKET_PATH: path.join(home, 'bridge.sock'), FORSION_WINDOW_STANDBY: warm ? '1' : '0' } })
    const main = await app.firstWindow()
    await main.waitForSelector('.shell-host', { state: 'attached' })
    assert(await skipOnboarding(main))
    await app.evaluate(({ BrowserWindow }) => {
      // On macOS an occluded quiet window can miss 'show'. Timestamp the native
      // call itself and check actual visibility independently in both runs.
      const show = BrowserWindow.prototype.showInactive
      BrowserWindow.prototype.showInactive = function (...args) {
        const result = show.apply(this, args)
        this.firstShow ??= Date.now()
        return result
      }
    })
    const find = async (kind) => {
      for (let i = 0; i < 500; i++) {
        const w = app.windows().find((w) => w.url().includes('window=' + kind))
        if (w) return w
        await main.waitForTimeout(20)
      }
      assert.fail('Missing window ' + kind)
    }
    const native = (query) => app.evaluate(({ app, BrowserWindow }, query) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith(query))
      if (!win) throw Error('Missing native window ' + query)
      const mem = app.getAppMetrics().find(m => m.pid === win.webContents.getOSProcessId())?.memory
      return { id: win.id, shown: win.firstShow, visible: win.isVisible(), rss: Math.round(mem.workingSetSize / 1024) }
    }, query)
    const waitSpare = async () => {
      const page = await find('standby')
      await page.waitForFunction(() => document.documentElement.dataset.standby === 'ready')
      const state = await native(await page.evaluate(() => location.search))
      assert(!state.visible && !state.shown)
      assert(await page.evaluate(() => !document.querySelector('#root > *, #tangu-splash') && !document.documentElement.dataset.coreTangu))
      return { page, state }
    }
    const active = () => main.evaluate(() => localStorage.getItem('forsion_tangu_active_space'))
    const rows = []
    for (const id of Object.keys(selectors)) {
      const detached = id === 'space' || id === 'view'
      // One extra first request on Windows changes the style of the single spare.
      const adapt = process.platform === 'win32' && warm && id === 'space'
      for (let i = adapt ? -1 : 0; i < samples; i++) {
        const spare = warm ? await waitSpare() : null
        const before = await active()
        const click = await main.evaluate(id => {
          const button = document.querySelector('.rb [data-id="rb-' + id + '"] .rb-btn')
          const t = Date.now()
          if (id === 'space') void window.tangu.openDetached([], undefined, { space: 'home' })
          else if (id === 'view') void window.tangu.openDetached([{ type: 'changelog', params: {} }])
          else button.click()
          return t
        }, id)
        const panel = await find(detached ? 'detached' : 'floating')
        await panel.locator(selectors[id]).first().waitFor({ timeout: 15000 })
        await panel.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0)
        const info = await panel.evaluate(() => ({
          query: location.search, pkg: document.documentElement.dataset.coreTangu,
          paint: Math.round(performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0].startTime),
        }))
        assert.equal(new URL(panel.url()).pathname, new URL(main.url()).pathname, 'must share the ordinary entry path')
        const opened = await native(info.query)
        assert(opened.visible && opened.shown >= click && info.paint >= click, JSON.stringify({ id, click, info, opened }))
        if (process.env.TANGU_UI === 'bundle') assert(info.pkg, 'Build tangu-agent before testing the bundled UI')
        if (spare && i >= 0) assert.equal(opened.id, spare.state.id, 'must use the waiting renderer')
        if (id === 'space') assert.equal(new URLSearchParams(info.query).get('space'), 'home')
        assert.equal(await active(), before)
        const row = { id, warm, show: opened.shown - click, paint: info.paint - click, spareMiB: spare?.state.rss }
        if (i >= 0) rows.push(row)
        console.log(JSON.stringify(row))
        if (i === 0 && warm && process.env.WINDOW_SCREENSHOTS) {
          await panel.screenshot({ path: path.join(process.env.WINDOW_SCREENSHOTS, id + '.png') })
        }
        await panel.close()
      }
    }
    if (warm) {
      // Direct opens, including a second target delivered before the first
      // mount. The next panel must work even with the spare already consumed.
      const parked = await waitSpare()
      await main.evaluate(() => {
        const open = window.tangu.openFloatingPanel
        void open({ id: 'settings', title: 'Settings', builtin: 'settings' })
        void open({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'theme' } })
        void open({ id: 'market', title: 'Store', builtin: 'market' })
      })
      const panelFor = async (id, selector) => {
        for (let i = 0; i < 500; i++) {
          const page = app.windows().find(p => p.url().includes('id=' + id))
          if (page) {
            await page.locator(selector).first().waitFor({ timeout: 10000 })
            return page
          }
          await main.waitForTimeout(20)
        }
        assert.fail('Missing ' + id)
      }
      const settings = await panelFor('settings', '.theme-grid')
      const market = await panelFor('market', '.mk-body')
      assert.equal(app.windows().filter(p => p.url().includes('id=settings')).length, 1)
      if (process.platform !== 'win32') assert.equal(settings, parked.page)
      await settings.reload()
      await settings.locator('.theme-grid').first().waitFor()
      await settings.close()
      await market.close()
      const spare = await waitSpare()
      const closed = spare.page.waitForEvent('close', { timeout: 5000 })
      await main.evaluate(() => window.tangu.setConfig({ closeAction: 'tray' }))
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('window=')).close())
      await closed
    }
    return rows
  } finally {
    await app?.close()
    await stub.close()
    for (const p of [home, home + '-workspace']) fs.rmSync(p, { force: true, recursive: true })
  }
}

async function run() {
  const cold = await measure(false)
  const warm = await measure(true)
  for (const id of [...Object.keys(selectors), 'all']) {
    const result = { id }
    for (const metric of ['show', 'paint']) {
      const value = rows => median(rows.filter(row => id === 'all' || row.id === id).map(row => row[metric]))
      result[metric] = { cold: value(cold), ready: value(warm), speedup: +(value(cold) / value(warm)).toFixed(2) }
    }
    console.log('median', JSON.stringify(result))
  }
  console.log('Idle renderer RSS including shared pages (MiB)', median(warm.map(row => row.spareMiB)))
}
run().catch(e => { console.error(e); process.exitCode = 1 })
