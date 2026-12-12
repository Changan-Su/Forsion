// From mobile/, run node scripts/phone-hands.e2e.cjs. OUT captures real settings UI with a simulated Capacitor bridge.
const assert = require('node:assert/strict')
const { mkdir } = require('node:fs/promises')
const path = require('node:path')
const { chromium } = require('../../desktop/node_modules/playwright-core')

async function scenario(browser, base, state, lang) {
  const zh = lang === 'zh'
  const page = await browser.newPage({
    locale: zh ? 'zh-CN' : 'en-GB', viewport: { width: zh ? 390 : 360, height: 800 }, hasTouch: true, isMobile: true,
  })
  const calls = []
  page.on('console', msg => { if (msg.text().includes('[harness]')) calls.push(msg.text()) })
  page.on('pageerror', e => console.error(e.message))
  try {
    await page.addInitScript(value => localStorage.setItem('tangu_locale', value), lang)
    await page.route('**/api/**', route => route.abort())
    await page.goto(new URL('/settings-harness.html?phone=' + state + (zh ? '' : '&dark'), base).href)
    await page.locator('.settings-mobile-row[data-settings-tab="advanced"]').click({ timeout: 20000 })
    await page.locator('.settings-mobile-subrow[data-settings-sub="a-experimental"]').click({ timeout: 5000 })
    const toggle = page.locator('[data-setting-anchor="phone-control"] [role="switch"]')
    const row = page.locator('[data-setting-anchor="phone-hands"]')
    const button = row.getByRole('button')
    await toggle.waitFor()
    assert.equal(await row.count(), state ? 1 : 0)
    if (state) {
      const labels = {
        engine_missing: /安装本机环境|install the local environment/,
        engine_update: /安装引擎更新|engine update/,
        missing: /Hands\.zip/,
        signature_mismatch: /签名不匹配|signature does not match/,
        proto_mismatch: /版本不匹配|Version mismatch/,
        disabled: /手动开启|Turn on Forsion Hands/,
        ready: /已就绪|Ready/,
      }
      assert.match(await row.innerText(), labels[state])
      const hasButton = !state.startsWith('engine_') && state !== 'ready'
      assert.equal(await button.count(), hasButton ? 1 : 0)
      await row.scrollIntoViewIfNeeded()
      await page.evaluate(() => document.fonts.ready)
      assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      if (process.env.OUT) {
        await mkdir(process.env.OUT, { recursive: true })
        await page.screenshot({ path: path.join(process.env.OUT, state + '-' + lang + '.png'), animations: 'disabled' })
      }
      if (state === 'disabled') {
        await button.click()
        assert.ok(calls.includes('[harness] openAccessibilitySettings'))
      }
      await toggle.click()
      await page.locator('[data-setting-anchor="phone-control"] [aria-checked="false"]:enabled').waitFor()
      assert.match(await row.innerText(), /请先允许|First allow/)
      if (hasButton) assert.ok(await button.isDisabled())
      await toggle.click()
      await page.locator('[data-setting-anchor="phone-control"] [aria-checked="true"]:enabled').waitFor()
      assert.match(await row.innerText(), labels[state])
    }
    console.log('PASS', state || 'legacy', lang)
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(-500))
    throw e
  } finally {
    await page.close()
  }
}

async function main() {
  const { createServer } = await import('vite')
  const dev = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
  let browser
  try {
    await dev.listen()
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXE })
    for (const lang of ['zh', 'en']) {
      for (const state of ['disabled', 'ready', 'missing', 'signature_mismatch', 'proto_mismatch', 'engine_missing', 'engine_update', '']) {
        await scenario(browser, dev.resolvedUrls.local[0], state, lang)
      }
    }
  } finally {
    await browser?.close()
    await dev.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
