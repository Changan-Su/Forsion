// Run the production renderer components in a hidden Electron window with fixture callbacks only.
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const assert = require('node:assert/strict')
if (process.versions.electron) {
  const { app, BrowserWindow } = require('electron')
  app.setActivationPolicy?.('prohibited')
  app.whenReady().then(() => {
    const win = new BrowserWindow({ show: false, frame: false, webPreferences: { backgroundThrottling: false } })
    win.loadURL(process.env.FIT_URL)
  })
} else {
  run().catch(error => { console.error(error); process.exitCode = 1 })
}

async function run() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-fit-'))
  const { createServer } = await import('vite')
  const server = await createServer({ root: path.resolve('frontend'), server: { host: '127.0.0.1', port: 0 } })
  let app
  try {
    await server.listen()
    const url = server.resolvedUrls.local[0] + 'ui-fit.html'
    app = await require('./lib/launch-electron.cjs').launch({
      args: [__filename, '--user-data-dir=' + home],
      env: { ...process.env, FIT_URL: url, TANGU_HOME: path.join(home, 'tangu') },
    })
    const page = await app.firstWindow()
    page.on('pageerror', e => console.error(e.message))
    page.setDefaultTimeout(8000)
    page.setDefaultNavigationTimeout(60000) // a cold vite on a busy machine
    const dialog = page.locator('dialog[open]:not([data-lcl-exit])')
    const panel = dialog.locator('.dialog')
    const body = dialog.locator('.dialog-body')
    const action = dialog.locator('[data-danger]')
    const settle = () => page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished.catch(() => {})))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    async function reachable(loc) {
      assert.ok(await loc.evaluate(el => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }), String(loc))
    }
    async function bounds(top, bottom) {
      const result = await panel.evaluate(el => {
        const r = el.getBoundingClientRect()
        return [r.left, r.right, r.top, r.bottom, ...[el, el.querySelector('.dialog-body')].map(n => n.scrollWidth - n.clientWidth)]
      })
      const [l,r,t,b,...overflow] = result
      assert.ok(l >= -1 && r <= page.viewportSize().width + 1 && t >= top - 1 && b <= bottom + 1 && Math.max(...overflow) <= 1, JSON.stringify(result))
    }
    await require('./ui-fit-surfaces.cjs')(page, url, settle, reachable)
    // The first one is an engine without currentCSSZoom (Chrome before 128, still the WebView of many phones).
    await page.addInitScript(() => { if (location.search.includes('old-engine')) delete Element.prototype.currentCSSZoom })
    for (const [width,height,zoom,lang] of [[390,640,1.15,'en&old-engine'],[960,540,1.1,'zh'],[720,450,1.25,'en'],[360,320,1.25,'en']]) {
      await page.setViewportSize({ width, height })
      await page.goto(url + '?' + lang)
      await page.locator('#remove').waitFor({ timeout: 60000 })
      await page.evaluate(z => {
        window.tangu = { telemetryReport() {}, mobile: window.innerWidth < 400 }
        document.body.style.zoom = String(z)
        document.documentElement.style.setProperty('--uiz', String(z))
      }, zoom)
      await require("./ui-fit-dialogs.cjs")(page, settle, bounds, height)
      await page.click('#remove')
      await dialog.waitFor()
      await settle()
      await bounds(0,height)
      assert.ok(await body.evaluate(el => el === document.activeElement))
      if (width > 400) {
        assert.ok(await body.evaluate(el => el.scrollHeight > el.clientHeight))
        await reachable(action)
      }
      if (width === 720) {
        // Negative control: reproduce the old unbounded panel and verify the detector.
        await panel.evaluate(el => { el.style.maxHeight = 'none' })
        await settle()
        await assert.rejects(bounds(0, height), { code: 'ERR_ASSERTION' })
        await panel.evaluate(el => { el.style.maxHeight = '' })
        await settle()
        await bounds(0, height)
      }
      if (process.env.OUT) await page.screenshot({ path: path.join(process.env.OUT, width + '.png') })
      await page.keyboard.press('Shift+Tab')
      assert.ok(await action.evaluate(el => el === document.activeElement))
      await page.keyboard.press('Tab')
      assert.ok(await body.evaluate(el => el === document.activeElement))
      await dialog.locator('input').last().check()
      await dialog.locator('[data-reason="unused"]').click()
      await action.click()
      assert.equal(await page.textContent('output'), '[{"11":true},"unused"]')
      assert.equal(await page.evaluate(() => document.activeElement.id), 'remove')
      console.log('PASS', width, height, zoom, lang)
    }
    await page.click('#prompt')
    await dialog.waitFor()
    const input = dialog.locator('input')
    assert.ok(await input.evaluate(el => el === document.activeElement))
    await page.evaluate(() => {
      document.body.style.setProperty('--nc-top', '32')
      document.body.style.setProperty('--nc-bottom', '48')
      Object.defineProperties(visualViewport, { height: { value: 160 }, offsetTop: { value: 12 } })
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await settle()
    await bounds(32,172)
    const padding = await dialog.evaluate(el => {
      const css = getComputedStyle(el)
      return [parseFloat(css.paddingTop) * el.currentCSSZoom, parseFloat(css.paddingBottom)]
    })
    assert.ok(Math.abs(padding[0] - 20) < 1 && padding[1] === 0, JSON.stringify(padding))
    assert.ok(await panel.evaluate(el => el.hasAttribute('data-scroll-panel') && el.scrollHeight > el.clientHeight))
    await reachable(input)
    await input.fill('Renamed')
    await input.evaluate(el => {
      const box = el.closest('dialog')
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
      box.dispatchEvent(new Event('cancel', { cancelable: true }))
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }))
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      box.dispatchEvent(new Event('cancel', { cancelable: true }))
    })
    await settle()
    assert.equal(await input.inputValue(), 'Renamed')
    assert.equal(await dialog.count(), 1)
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'prompt')
    await page.click('#prompt')
    await page.evaluate(() => {
      document.body.style.zoom = '1.5'
      document.documentElement.style.setProperty('--uiz', '1.5')
      window.dispatchEvent(new Event('forsion:uizoom'))
    })
    await settle()
    await bounds(32,172)
    await reachable(input)
    await input.fill('Renamed')
    await dialog.locator('[data-primary]').click()
    assert.equal(await page.textContent('output'), 'Renamed')
    console.log('PASS simulated keyboard, insets, focus, cancel and submit')
  } finally {
    await app?.close()
    await server.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
}
