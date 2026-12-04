// Exercise the production settings panel and IPC with an isolated profile and stub engine.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

async function main() {
  const root = path.resolve(__dirname, '..')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-cloud-route-ui-'))
  const stub = await startStubEngine({ sessions: [], messages: [], agents: [], engines: [] })
  let app
  try {
    const userdata = path.join(home, 'userdata')
    app = await electron.launch({args:[`--user-data-dir=${userdata}`, '--lang=zh-CN',root], cwd:root,
      env:{...process.env,TANGU_HOME:home,TANGU_BACKEND_URL:stub.url}})
    const main = await app.firstWindow()
    await main.waitForSelector('#root')
    await skipOnboarding(main)
    await main.evaluate(() => window.tangu.openFloatingPanel({id:'settings',title:'Settings',builtin:'settings',params:{tab:'connection'}}))
    let settings = app.windows().find(w => w !== main)
    if (!settings) settings = await app.waitForEvent('window')
    const panel = settings.locator('[data-setting-anchor="cloud-routes"]')
    await panel.locator('summary').click({timeout:30000})
    const menus = panel.locator('select')
    assert.equal(await menus.count(),6)
    for (const menu of await menus.all()) assert.equal(await menu.inputValue(),'auto')
    await panel.locator('#cloud-route-market').selectOption('hk')
    await settings.waitForFunction(async () => (await window.tangu.cloudRoutes.get()).preferences.market === 'hk')
    assert.equal(await panel.locator('#cloud-route-connect').inputValue(),'auto')
    await panel.locator('summary').click()
    await panel.locator('summary').click()
    assert.equal(await panel.locator('#cloud-route-market').inputValue(),'hk')
    const target = process.env.ROUTE_SETTINGS_SHOT || path.join(home,'service-routes.png')
    await panel.scrollIntoViewIfNeeded()
    await settings.screenshot({path:target})
    console.log('Verified six defaults, independent pin, settings re-entry and persisted preference. Screenshot:',target)
  } finally { await app?.close(); await stub.close() }
}
main().catch(e=>{ console.error(e); process.exitCode=1 })
