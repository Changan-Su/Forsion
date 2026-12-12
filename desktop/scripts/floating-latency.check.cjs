// Real Electron windows with no hover lead. Run with TANGU_UI=bundle after
// building tangu-agent to include the packaged UI selection and evaluation.
// Default control: same build, separate processes. WINDOW_BASELINE_ROOT can
// point to the desktop directory of an earlier build for end-to-end timing.
// WINDOW_ROLES=settings,market limits the timed run to those two buttons.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const selectors = { settings: '.settings-nav', market: '.mk-body', space: '.hp-root', view: '.changelog-view' }
const roles = process.env.WINDOW_ROLES?.split(',') ?? Object.keys(selectors)
assert(roles.every(role => Object.hasOwn(selectors, role)) && new Set(roles).size === roles.length, 'Unknown or repeated window role')
const samples = Number(process.env.WINDOW_SAMPLES || 4)
assert(Number.isSafeInteger(samples) && samples > 0)
const median = (xs) => {
  xs.sort((a, b) => a - b)
  return (xs[Math.floor((xs.length - 1) / 2)] + xs[Math.floor(xs.length / 2)]) / 2
}

async function measure(shared) {
  const root = !shared && process.env.WINDOW_BASELINE_ROOT
    ? path.resolve(process.env.WINDOW_BASELINE_ROOT) : path.resolve(__dirname, '..')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-latency-'))
  const data = path.join(home, 'userdata')
  const stub = await startStubEngine({ sessions: [] })
  let app
  try {
    fs.mkdirSync(data + '-dev')
    fs.writeFileSync(path.join(data + '-dev', 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', closeAction: 'tray', backendUrl: stub.url, token: 'panel-test' }))
    app = await electron.launch({ args: [`--user-data-dir=${data}`, '--lang=en-GB', root], cwd: root,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, PI_CU_SOCKET_PATH: path.join(home, 'bridge.sock'), FORSION_SEPARATE_RENDERERS: shared ? '0' : '1' } })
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
      return { pid: win.webContents.getOSProcessId(), parent: !!win.getParentWindow(), shown: win.firstShow, visible: win.isVisible(), rss: Math.round(mem.workingSetSize / 1024) }
    }, query)
    const idle = () => app.evaluate(({ app, BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows()
      const renderers = app.getAppMetrics().filter(m => m.type === 'Tab')
      return { windows: windows.length, renderers: renderers.length,
        rendererMiB: Math.round(renderers.reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024) }
    })
    const mainPid = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getOSProcessId())
    await main.evaluate(() => sessionStorage.setItem('panel-test', 'main'))
    const start = await idle()
    assert.equal(start.windows, 1)
    const active = () => main.evaluate(() => localStorage.getItem('forsion_tangu_active_space'))
    const rows = []
    // Interleave roles so long runs distribute cache and GC effects.
    for (let i = 0; i < samples; i++) {
      for (let j = 0; j < roles.length; j++) {
        const id = roles[(i + j) % roles.length]
        const detached = id === 'space' || id === 'view'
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
          query: location.search, linked: !!window.opener || !!sessionStorage.getItem('panel-test'), pkg: document.documentElement.dataset.coreTangu,
          paint: Math.round(performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0].startTime),
        }))
        assert.equal(new URL(panel.url()).pathname, new URL(main.url()).pathname, 'must share the ordinary entry path')
        const opened = await native(info.query)
        assert(opened.visible && opened.shown >= click && info.paint >= click, JSON.stringify({ id, click, info, opened }))
        if (process.env.TANGU_UI === 'bundle') assert(info.pkg, 'Build tangu-agent before testing the bundled UI')
        assert(!info.linked && !opened.parent, 'must have independent session storage, opener and native lifetime')
        assert.equal(opened.pid === mainPid, shared, 'unexpected renderer process')
        if (id === 'space') assert.equal(new URLSearchParams(info.query).get('space'), 'home')
        assert.equal(await active(), before)
        const row = { id, shared, show: opened.shown - click, paint: info.paint - click, rendererMiB: opened.rss }
        rows.push(row)
        console.log(JSON.stringify(row))
        if (i === 0 && shared && process.env.WINDOW_SCREENSHOTS) {
          await panel.screenshot({ path: path.join(process.env.WINDOW_SCREENSHOTS, id + '.png') })
        }
        await panel.close()
      }
    }
    const closed = await idle()
    await main.waitForTimeout(12000)
    const end = await idle()
    console.log('idle', JSON.stringify({ shared, start, closed, end }))
    assert.equal(end.windows, 1)
    assert.equal(end.renderers, start.renderers)
    assert.equal(await main.evaluate(() => sessionStorage.getItem('panel-test')), 'main')
    if (shared) {
      // Two requests for one panel before mount plus a different window.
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
      await settings.evaluate(() => sessionStorage.setItem('panel-test', 'child'))
      await settings.reload()
      await settings.locator('.theme-grid').first().waitFor()
      assert.equal(await settings.evaluate(() => sessionStorage.getItem('panel-test')), 'child')
      // The main window can reload or go to the tray without closing either panel.
      await main.reload()
      await main.waitForSelector('.shell-host', { state: 'attached' })
      await market.locator('.mk-body').first().waitFor()
      await settings.locator('.theme-grid').first().waitFor()
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes('window=')).hide())
      assert((await native(await market.evaluate(() => location.search))).visible)
      await settings.close()
      await market.close()
    }
    return rows
  } finally {
    await app?.close()
    await stub.close()
    for (const p of [home, home + '-workspace']) fs.rmSync(p, { force: true, recursive: true })
  }
}

async function run() {
  const separate = await measure(false)
  const shared = await measure(true)
  for (const id of [...roles, 'all']) {
    const result = { id }
    for (const metric of ['show', 'paint']) {
      const value = rows => median(rows.filter(row => id === 'all' || row.id === id).map(row => row[metric]))
      result[metric] = { separate: value(separate), shared: value(shared), speedup: +(value(separate) / value(shared)).toFixed(2) }
    }
    console.log('median', JSON.stringify(result))
  }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
