// Real ribbon clicks, native show events and panel content, using isolated app data.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

async function run() {
  const root = path.resolve(__dirname, '..')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-latency-'))
  const data = path.join(home, 'userdata')
  const stub = await startStubEngine({ sessions: [] })
  let app
  try {
    fs.mkdirSync(data + '-dev')
    fs.writeFileSync(path.join(data + '-dev', 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'panel-test' }))
    app = await electron.launch({ args: [`--user-data-dir=${data}`, '--lang=en-GB', root], cwd: root,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, PI_CU_SOCKET_PATH: path.join(home, 'bridge.sock') } })
    const main = await app.firstWindow()
    await main.waitForSelector('.shell-host', { state: 'attached' })
    assert(await skipOnboarding(main))
    await main.evaluate(() => window.addEventListener('click', () => { window.lastClick = Date.now() }, true))
    await app.evaluate(({ app, ipcMain }) => {
      // Alternate identical clicks with and without speculative work in this isolated app.
      const [listener] = ipcMain.listeners('window:prepareFloating')
      app.setWarmup = (enabled) => {
        ipcMain.removeListener('window:prepareFloating', listener)
        if (enabled) ipcMain.on('window:prepareFloating', listener)
      }
      app.on('browser-window-created', (_, w) => {
        w.stamps = { created: Date.now() }
        w.webContents.ipc.on('window:floatingPainted', () => { w.stamps.painted = Date.now() })
        w.on('show', () => { w.stamps.shown = Date.now() })
      })
    })
    const button = (id) => main.locator(`.rb [data-id="rb-${id}"] .rb-btn`).first()
    const moveAway = () => main.mouse.move(400, 400)
    const shown = async (id) => app.evaluate(({ BrowserWindow }, id) => {
      const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('id=' + id))
      return w && { ...w.stamps, visible: w.isVisible(), id: w.id }
    }, id)
    // Hover alone must not show a panel, mount its content, or leave a live window behind.
    const pending = app.waitForEvent('window', { timeout: 10000 })
    await button('settings').hover()
    const spare = await pending
    await spare.waitForLoadState('load')
    await moveAway()
    const state = await shown('settings')
    assert(state && !state.visible && !state.shown)
    assert.equal(await spare.locator('.floating-native-root').count(), 0)
    await spare.waitForEvent('close', { timeout: 8000 })
    assert.equal(await shown('settings'), undefined)

    // A fully prepared window has already painted an empty document. Require real
    // content before showing it.
    const standby = app.waitForEvent('window', { timeout: 10000 })
    await button('market').hover()
    const market = await standby
    await market.waitForLoadState('load')
    await main.waitForTimeout(150)
    assert.equal((await shown('market')).visible, false)
    assert.equal(await market.locator('.mk-body').count(), 0)
    await button('market').click()
    await market.locator('.mk-body').first().waitFor()
    await market.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0)
    const opened = await shown('market')
    assert(opened.visible && opened.painted <= opened.shown, JSON.stringify(opened))
    console.log('Fully prepared Store', { showMs: opened.shown - await main.evaluate(() => window.lastClick) })
    await market.close()

    const rows = []
    for (const warm of [false, true, true, false, false, true]) {
      await app.evaluate(({ app }, enabled) => app.setWarmup(enabled), warm)
      for (const id of ['settings', 'market']) {
        await moveAway()
        await button(id).hover()
        await main.waitForTimeout(250)
        await button(id).click()
        const click = await main.evaluate(() => window.lastClick)
        const matches = (w) => w.url().includes('window=floating') && w.url().includes('id=' + id)
        let panel
        for (let i = 0; !panel && i < 500; i++) {
          panel = app.windows().find(matches)
          if (!panel) await main.waitForTimeout(10)
        }
        assert(panel, id)
        const content = id === 'settings' ? '.settings-nav' : '.mk-body'
        await panel.locator(content).first().waitFor({ timeout: 15000 })
        await panel.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0)
        const paint = await panel.evaluate(() => Math.round(performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0].startTime))
        const native = await shown(id)
        assert(native.visible && native.shown >= click && paint >= click)
        assert.equal(native.created < click, warm, 'warm cases must have started before the click')
        const row = { id, warm, leadMs: click - native.created, showMs: native.shown - click, paintMs: paint - click }
        rows.push(row)
        console.log(row)
        await button(id).click()
        await main.waitForTimeout(100)
        assert.equal((await shown(id)).id, native.id)
        assert.equal(app.windows().filter(matches).length, 1)
        await panel.close()
      }
    }
    const median = (samples, field) => {
      const sorted = samples.map((r) => r[field]).sort((a, b) => a - b)
      return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2
    }
    for (const warm of [false, true]) {
      const samples = rows.filter((r) => r.warm === warm)
      console.log('Median', { warm, showMs: median(samples, 'showMs'), paintMs: median(samples, 'paintMs') })
    }
  } finally {
    await app?.close()
    await stub.close()
    for (const p of [home, home + '-workspace']) fs.rmSync(p, { force: true, recursive: true })
  }
}
run().catch(e => { console.error(e); process.exitCode = 1 })
