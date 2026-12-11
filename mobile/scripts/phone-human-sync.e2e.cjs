// Start mobile Vite, then run with HARNESS_URL=http://127.0.0.1:5278 and, optionally, CHROMIUM_EXE and OUT.
const assert = require('node:assert/strict')
const { mkdir } = require('node:fs/promises')
const path = require('node:path')
const { chromium } = require('../../desktop/node_modules/playwright-core')

const base = process.env.HARNESS_URL || 'http://127.0.0.1:5278'
const labels = {
  en: { details: 'Local environment details', sync: 'Sync About me', stop: 'Stop' },
  zh: { details: '本机环境详情', sync: '同步我的资料', stop: '停止' },
}

async function waitForSetting(toggle, on) {
  await toggle.and(toggle.page().locator(`[aria-checked="${on}"]:enabled`)).waitFor()
}

async function verify(browser, mode, lang) {
  const page = await browser.newPage({ viewport: { width: 411, height: 914 } })
  await page.addInitScript((value) => localStorage.setItem('tangu_locale', value), lang)
  const { details, sync, stop } = labels[lang]
  try {
    await page.goto(new URL(`/settings-harness.html?phoneengine=${mode}`, base).href)
    const toggle = page.getByRole('switch', { name: sync })
    const more = page.getByRole('button', { name: details })
    const stopButton = page.getByRole('button', { name: stop, exact: true })
    await more.click()
    await waitForSetting(toggle, true)
    assert.equal(await stopButton.isVisible(), mode !== 'stopped')
    if (process.env.OUT && (mode === 'running' || mode === 'stopped')) {
      await mkdir(process.env.OUT, { recursive: true })
      await page.screenshot({ path: path.join(process.env.OUT, `phone-human-sync-${mode}-${lang}.png`) })
    }
    await toggle.click()
    await waitForSetting(toggle, false)
    assert.equal(await stopButton.isVisible(), mode === 'running' || mode === 'old')
    await more.click()
    await more.click()
    await waitForSetting(toggle, false)
    await toggle.click()
    await waitForSetting(toggle, true)
    console.log(`PASS ${mode} ${lang}`)
  } finally {
    await page.close()
  }
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXE })
  try {
    await verify(browser, 'stopped', 'zh')
    for (const mode of ['running', 'old', 'relay-error']) await verify(browser, mode, 'en')
  } finally {
    await browser.close()
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
