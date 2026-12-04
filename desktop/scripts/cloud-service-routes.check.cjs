// Exercise the production settings panel and IPC with an isolated profile and stub engine.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

async function main() {
  const fixture = process.env.ROUTE_SETTINGS_TEST_APP
  const root = fixture || path.resolve(__dirname, '..')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-cloud-route-ui-'))
  const stub = await startStubEngine({ sessions: [], messages: [], agents: [], engines: [] })
  let app
  try {
    const userdata = path.join(home, 'userdata')
    if (fixture) {
      const devProfile = userdata + '-dev'
      fs.mkdirSync(devProfile, { recursive: true })
      fs.writeFileSync(path.join(devProfile, 'tangu-desktop-config.json'),
        JSON.stringify({ mode: 'managed', backendUrl: stub.url }))
    }
    app = await electron.launch({
      args: [`--user-data-dir=${userdata}`, '--lang=zh-CN', root], cwd: root,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url },
    })
    const main = await app.firstWindow()
    await main.waitForSelector('#root')
    await skipOnboarding(main)
    await main.evaluate(tab => window.tangu.openFloatingPanel({
      id: 'settings', title: 'Settings', builtin: 'settings', params: { tab },
    }), fixture ? 'forsion/f-conn' : 'connection')
    const settings = app.windows().find(w => w !== main) || await app.waitForEvent('window')
    if (fixture) {
      await settings.getByRole('button', { name: /后端连接|backend connection/i }).click()
    }
    const panel = settings.locator('[data-setting-anchor="cloud-routes"]')
    const summary = panel.locator('summary')
    await summary.waitFor()
    if (!await panel.evaluate(el => el.open)) await summary.click()
    const menus = panel.locator('select')
    await menus.first().waitFor()
    assert.equal(await menus.count(), 6)
    for (const menu of await menus.all()) assert.equal(await menu.inputValue(), 'auto')

    async function choose(id, preference) {
      await panel.locator('#cloud-route-' + id).selectOption(preference)
      await settings.waitForFunction(async ([service, expected]) =>
        (await window.tangu.cloudRoutes.get()).preferences[service] === expected, [id, preference])
    }

    await choose('market', 'hk')
    assert.equal(await panel.locator('#cloud-route-connect').inputValue(), 'auto')
    await summary.click()
    await menus.first().waitFor({ state: 'detached' })
    await summary.click()
    assert.equal(await panel.locator('#cloud-route-market').inputValue(), 'hk')
    if (fixture) {
      // An isolated application with the companion Extend built and signed for its own test key.
      const state = await settings.evaluate(() => window.tangu.cloudRoutes.get())
      assert.equal(state.extendReady, true)
      for (const id of ['chat', 'tts', 'catalog', 'connect', 'vault']) await choose(id, 'direct')
      await choose('chat', 'auto')
      await choose('connect', 'auto')
      await choose('catalog', 'auto')
      await choose('vault', 'auto')
    }
    const target = process.env.ROUTE_SETTINGS_SHOT || path.join(home, 'service-routes.png')
    await panel.scrollIntoViewIfNeeded()
    await settings.screenshot({ path: target })
    console.log('Verified six defaults, independent route choices and settings re-entry.', target)
  } finally {
    await app?.close()
    await stub.close()
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
