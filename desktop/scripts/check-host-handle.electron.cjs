/** Build desktop first, then run node scripts/check-host-handle.electron.cjs.
 * Real contextBridge stack probe. Only frame visibility booleans leave the two worlds. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const root = path.resolve(__dirname, '..')
const out = path.join(root, 'outputs', 'check-host-handle')
const market = 'market-11111111-1111-4111-8111-111111111111'
const operations = { 'plugins:data-peek': 'peekPluginData', 'plugins:storage': 'readText', 'addons:dataAccess:set': 'set' }
const report = { ok: false, step: 'fixture', stacks: [], checks: [], callers: [] }
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
}
async function until(read, label) {
  for (let n = 0; n < 200; n++) {
    const result = await read()
    if (result) return result
    await delay(100)
  }
  throw new Error(label)
}

// Keep all four calls on the synchronous stack of setup / the DOM callback.
const refusal = "Error invoking remote method 'addons:dataAccess:set': Error: addon data access: bad add-on id (only Store add-ons)"
const readerCode = `
if (sessionStorage.getItem('forsion.hostProbe') !== '1' || new URLSearchParams(location.search).get('window') === 'floating') return
const results = window.__hostChecks = []
async function run(stage) {
  try {
    const settle = (p, expectRefusal = false) => p.then(v => expectRefusal ? false : v, e => {
      const error = String(e && e.message || e)
      results.push({ stage, part: true, error: error.slice(0, 200) })
      if (expectRefusal && error === ${JSON.stringify(refusal)}) return true
      throw e
    })
    const [peek, read, refused, grant] = await Promise.all([
      settle(window.amadeusLocal.peekPluginData('probe-target', 'probe-reader')),
      settle(window.amadeusLocal.pluginStorage({ id: 'probe-target', op: 'readText', path: 'fixture.txt' })),
      settle(window.tangu.addonDataAccess.set('probe-reader', { 'probe-target': true }), true),
      settle(window.tangu.addonDataAccess.set('${market}', { 'probe-target': false }))
    ])
    await ctx.storage.write('own.txt', stage)
    const own = await ctx.storage.readText('own.txt')
    results.push({
      stage, peek: peek === '{"demo":true}', read: read === 'fixture',
      refused, grant: grant?.ok === true && grant.choices?.['${market}']?.['probe-target'] === false,
      own: own === stage && ctx.host?.data.storage === ctx.storage
    })
  } catch (e) { results.push({ stage, failed: true, error: String(e && e.message || e).slice(0, 200) }) }
}
const button = document.createElement('button')
button.id = 'host-probe-button'
button.textContent = 'Probe'
button.onclick = () => run('button')
document.body.appendChild(button)
void run('setup')
return () => button.remove()
`

function verifyAttribution(entries, stacks) {
  assert.equal(entries.reduce((sum, r) => sum + r.count, 0), 8, 'no ctx operations in legacy usage')
  assert.equal(stacks.length, 8, 'exactly four public calls per stage')
  return Object.entries(operations).map(([channel, operation]) => {
    const observed = stacks.filter(s => s.channel === channel)
    const writes = operation === 'set'
    assert.deepEqual(observed.map(s => s.stage), writes ? ['setup', 'setup', 'button', 'button'] : ['setup', 'button'])
    const expected = observed.map(s => s.preload || s.main ? 'probe-reader' : 'unknown').sort()
    const rows = entries.filter(r => r.channel === channel && r.operation === operation)
    if (writes) {
      for (const id of ['probe-reader', market]) {
        assert.equal(rows.filter(r => r.claimedId === id).reduce((n, r) => n + r.count, 0), 2, 'count both grant outcomes')
      }
    }
    const actual = rows.flatMap(r => Array(r.count).fill(r.caller.kind === 'unknown' ? 'unknown' : r.caller.id)).sort()
    assert.deepEqual(actual, expected)
    return { operation, actual }
  })
}

async function loadDev(win, workspace, id, code) {
  const made = await win.evaluate(name => window.tangu.productsCreate(name), id)
  assert.ok(fs.realpathSync(made.dir).startsWith(fs.realpathSync(workspace) + path.sep), 'unexpected dev root')
  write(path.join(made.dir, 'manifest.json'), { id, name: id, version: '1.0.0', apiVersion: 1, main: 'main.js' })
  write(path.join(made.dir, 'main.js'), code)
  const product = await win.evaluate(dir => window.tangu.productsEnsure(dir), made.dir)
  await win.evaluate(key => window.tangu.productsUpdate(key, { devLoad: true }), product.id)
  await until(() => win.evaluate(async name => (await window.amadeus.listPlugins()).some(p => p.id === name && p.dev && !p.blocked), id), 'dev load')
}

async function main() {
  const electron = require('./lib/launch-electron.cjs')
  const { startStubEngine } = require('./lib/stub-engine.cjs')
  const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
  fs.mkdirSync(out, { recursive: true })
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-handle-'))
  const home = path.join(tmp, 'app')
  const workspace = path.join(tmp, 'work')
  const vault = path.join(workspace, 'Notes')
  const profile = path.join(tmp, 'userdata')
  const stub = await startStubEngine({ sessions: [], messages: [] })
  let app
  try {
    fs.mkdirSync(vault, { recursive: true })
    write(path.join(profile + '-dev', 'amadeus-config.dev.json'), { lastVault: vault, localVault: vault })
    write(path.join(profile + '-dev', 'tangu-desktop-config.json'), {
      mode: 'external', backendUrl: stub.url, token: 'local-fixture', pluginAddonsEnabled: true,
    })
    write(path.join(home, 'plugins-data', 'probe-target.json'), { demo: true })
    write(path.join(home, 'tangu', 'plugin-data', 'probe-target', 'fixture.txt'), 'fixture')
    // Only Store add-ons get a grant switch. This local fixture needs no Store account.
    write(path.join(home, 'plugins', market, 'manifest.json'), {
      id: 'grant-example', name: 'Grant example', main: 'main.js', version: '1.0.0', apiVersion: 2, extends: { id: 'probe-target' },
    })
    write(path.join(home, 'plugins', market, 'main.js'), '// No hooks')
    report.step = 'launch'
    app = await electron.launch({
      args: ['--user-data-dir=' + profile, '--lang=zh-CN', '--use-mock-keychain', '--password-store=basic', root],
      cwd: root,
      env: { ...process.env, HOME: tmp, USERPROFILE: tmp, TANGU_HOME: home, FORSION_WORKSPACE_DIR: workspace,
        TANGU_HARNESS_QUIET: '1', TANGU_BACKEND_URL: stub.url, TANGU_CLOUD_URL: stub.url, FORSION_TELEMETRY: '0' },
    })
    const win = await app.firstWindow()
    const userData = await app.evaluate(({ app }) => app.getPath('userData'))
    assert.ok(fs.realpathSync(userData).startsWith(fs.realpathSync(tmp) + path.sep), 'unexpected instance directory')
    const ledger = path.join(userData, 'plugin-host-usage.v1.json')
    const rows = () => fs.existsSync(ledger) ? JSON.parse(fs.readFileSync(ledger, 'utf8')).rows : []
    const total = () => rows().reduce((sum, r) => sum + r.count, 0)
    await win.waitForSelector('#root')
    await skipOnboarding(win)
    await win.waitForSelector('.dv-groupview')
    await win.evaluate(() => {
      localStorage.setItem('forsion_tangu_dev_mode', '1')
      sessionStorage.setItem('forsion.hostProbe', '1')
    })
    await win.reload()
    await win.waitForSelector('.dv-groupview')
    assert.equal(await win.evaluate(() => window.takePluginHost() === null), true)
    report.step = 'install dev copies'
    await loadDev(win, workspace, 'probe-target', '// Target')
    win.on('console', message => {
      const line = message.text()
      if (line.startsWith('[host-probe] ')) {
        const { channel, preload, main } = JSON.parse(line.slice('[host-probe] '.length))
        if (Object.hasOwn(operations, channel)) report.stacks.push({ stage: report.step, channel, preload, main })
      }
    })
    report.step = 'setup'
    await loadDev(win, workspace, 'probe-reader', readerCode)
    for (const stage of ['setup', 'button']) {
      report.step = stage
      if (stage === 'button') await win.locator('#host-probe-button').dispatchEvent('click')
      await win.waitForFunction(name => window.__hostChecks?.some(r => r.stage === name && !r.part), stage)
      const check = await win.evaluate(name => window.__hostChecks.find(r => r.stage === name && !r.part), stage)
      report.checks.push(...await win.evaluate(name => window.__hostChecks.filter(r => r.stage === name && r.part), stage), check)
      assert.deepEqual(check, { stage, peek: true, read: true, refused: true, grant: true, own: true })
      const expected = stage === 'setup' ? 4 : 8
      await until(() => total() >= expected, 'legacy writes')
      assert.equal(total(), expected)
    }
    report.step = 'verify attribution'
    const entries = rows()
    report.callers = verifyAttribution(entries, report.stacks)
    report.step = 'settings grant'
    await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'amadeus-plugins', n: Date.now() } }))
    const panel = await until(() => app.windows().find(p => p.url().includes('window=floating')), 'settings')
    await panel.locator('.settings-nav-subitem', { hasText: /已安装插件|Installed plugins/ }).click()
    const detail = async id => {
      await panel.locator('.plugin-card[data-plugin-id="' + id + '"] b').first().click()
      await panel.locator('[data-plugin-detail="' + id + '"]').waitFor()
    }
    await detail('probe-target')
    await panel.locator('[data-addon-data="' + market + '"][data-addon-data-state="off"]').waitFor()
    assert.equal(await panel.evaluate(() => localStorage.getItem('forsion_tangu_dev_mode')), '1')
    const toggle = panel.locator('[data-addon-data-switch="' + market + '"]')
    await toggle.click()
    await panel.locator('[data-addon-data="' + market + '"][data-addon-data-state="on"]').waitFor()
    await until(() => toggle.isEnabled(), 'settings grant finished')
    const saved = await panel.evaluate(() => window.tangu.addonDataAccess.get())
    assert.equal(saved.choices[market]['probe-target'], true)
    assert.equal(saved.gens[market]['probe-target'], 1, 'settings used confirm')
    const notices = await panel.locator('[data-plugin-host-legacy]').count()
    assert.equal(notices, 0)
    await panel.screenshot({ path: path.join(out, 'settings-grant.png') })
    await panel.locator('[data-plugin-back]').first().click()
    await detail('probe-reader')
    const attributed = report.callers.filter(c => c.actual.includes('probe-reader'))
    for (const { operation } of attributed) {
      await panel.locator('[data-host-operation="' + operation + '"]').waitFor()
    }
    if (attributed.length) await panel.locator('[data-plugin-host-legacy]').scrollIntoViewIfNeeded()
    await panel.screenshot({ path: path.join(out, 'detail.png') })
    await delay(500)
    assert.deepEqual(rows(), entries, 'host settings, usage and grant calls must stay out of the ledger')
    report.settings = { notices, before: entries.reduce((sum, row) => sum + row.count, 0), after: total() }
    report.ok = true
    report.step = 'done'
  } finally {
    write(path.join(out, 'result.json'), report)
    if (app) await app.close().catch(() => {})
    stub.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

module.exports = { readerCode, verifyAttribution }
if (require.main === module) main().then(() => console.log('PASS host handle'), () => {
  console.error('FAIL host handle at ' + report.step + ' (see outputs/check-host-handle/result.json)')
  process.exitCode = 1
})
