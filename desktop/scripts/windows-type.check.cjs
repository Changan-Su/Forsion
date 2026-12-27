/** Windows only. Run after npm run build. Isolated Electron with two actual renderer windows. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

async function run() {
  const cwd = path.resolve(__dirname, '..')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-type-'))
  const userdata = path.join(home, 'user')
  const stub = await startStubEngine({ sessions: [], messages: [], agents: [], engines: [] })
  let app
  try {
    fs.mkdirSync(userdata + '-dev')
    fs.writeFileSync(path.join(userdata + '-dev', 'tangu-desktop-config.json'),
      JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'e2e' }))
    app = await electron.launch({ cwd, args: ['--user-data-dir=' + userdata, '--lang=zh-CN', cwd],
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    const main = await app.firstWindow()
    await main.waitForSelector('#root', { timeout: 40000 })
    assert.ok(await skipOnboarding(main))
    const opened = app.waitForEvent('window', { predicate: w => w.url().includes('window=floating') })
    await main.evaluate(() => window.tangu.openFloatingPanel({
      id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'theme', anchor: 'fonts' },
    }))
    const settings = await opened
    const slider = settings.locator('#win-type-strength')
    await slider.waitFor()
    assert.equal(await slider.inputValue(), '100')
    assert.ok(await slider.isEnabled())
    const group = settings.locator('.settings-theme-fonts')
    const label = settings.locator('.settings-font-row > span').first()
    const weight = () => label.evaluate(el => Number(getComputedStyle(el).fontWeight))
    const dpr = await settings.evaluate(() => devicePixelRatio)
    const zoom = async target => {
      await app.evaluate(({ BrowserWindow }, factor) => {
        for (const w of BrowserWindow.getAllWindows()) {
          if (w.webContents.getURL().includes('window=floating')) w.webContents.setZoomFactor(factor)
        }
      }, target / dpr)
      await settings.waitForFunction(r => Math.abs(devicePixelRatio - r) < 0.001, target)
    }
    console.log('Native DPR', dpr, 'label weight', await weight(), 'screenshots', home)
    await group.screenshot({ path: path.join(home, 'native.png') })
    await zoom(1)
    await settings.waitForFunction(() => document.documentElement.style.getPropertyValue('--win-weight-meta') === '475')
    assert.equal(await weight(), 475)
    const faces = await settings.evaluate(async () =>
      (await document.fonts.load('475 12px "Noto Sans SC Variable"', '界面字体')).map(f => f.weight))
    assert.ok(faces.includes('100 900'), JSON.stringify(faces))
    const cdp = await settings.context().newCDPSession(settings)
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.settings-font-row > span' })
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
    console.log('Rendered label fonts', fonts)
    assert.ok(fonts.some(f => f.isCustomFont && f.glyphCount > 0 && /Noto Sans SC|Hanken Grotesk/.test(f.familyName)))
    await cdp.detach()
    await zoom(2)
    await settings.waitForFunction(() => !document.documentElement.dataset.winType)
    assert.equal(await weight(), 400)
    await zoom(1)
    await settings.waitForFunction(() => document.documentElement.dataset.winType)
    const presets = settings.locator('[data-setting-anchor="ui-zoom"] button')
    await presets.filter({ hasText: '120%' }).click()
    assert.ok((await weight()) < 475)
    await presets.filter({ hasText: '100%' }).click()
    assert.equal(await weight(), 475)
    await slider.press('Home')
    await main.waitForFunction(() => localStorage.getItem('forsion_windows_type_strength') === '0' && !document.documentElement.dataset.winType)
    assert.equal(await weight(), 400)
    await zoom(dpr)
    await slider.evaluate(el => el.blur())
    await settings.mouse.move(0, 0)
    await settings.locator('.ui-zoom-hud[data-open]').waitFor({ state: 'detached' })
    await group.screenshot({ path: path.join(home, 'native-off.png'), animations: 'disabled' })
    await zoom(1)
    await slider.press('End')
    assert.equal(await weight(), 520)
    await main.waitForFunction(() => localStorage.getItem('forsion_windows_type_strength') === '160' &&
      (devicePixelRatio >= 2 || document.documentElement.dataset.winType))
    const select = settings.locator('#font-ui')
    await select.selectOption('system')
    assert.ok(await slider.isDisabled())
    assert.equal(await weight(), 400)
    await select.selectOption('inter')
    assert.ok(await slider.isEnabled())
    assert.equal(await weight(), 520)
    // The panel stays mounted while another renderer updates preferences.
    await main.evaluate(() => window.tangu.broadcastUi({ prefs: { forsion_tangu_font_ui: 'system' } }))
    await settings.waitForFunction(() => !document.documentElement.dataset.winType)
    assert.equal(await select.inputValue(), 'system')
    assert.ok(await slider.isDisabled())
    console.log('PASS: variable CJK, DPR round trip, UI zoom, opt-out, strength and explicit font')
  } finally {
    await app?.close().catch(() => {})
    await stub.close?.()
  }
}

if (process.platform === 'win32') run().catch(err => { console.error(err); process.exitCode = 1 })
else console.log('Skipped: Windows only')
