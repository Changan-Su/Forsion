/** npm run e2e:dbversion — 手机入口、本机库和触屏表格，原生导航栏用 phone-stage 的替身。 */
const assert = require('node:assert/strict')
const path = require('node:path')
const { chromium } = require('../../desktop/node_modules/playwright-core')
const { findChromium } = require('../../desktop/scripts/lib/find-chromium.cjs')

async function main() {
  const { createServer } = await import('vite')
  const server = await createServer({ root: path.resolve(__dirname, '..'), server: { port: 0, strictPort: true } })
  let browser
  try {
    await server.listen()
    // stubApi 在模块加载时按端口区分页面资源和后端请求。
    process.env.STAGE_PORT = String(server.httpServer.address().port)
    const { stubApi, installChrome, stage, moduleUrl, loaded, SCREEN } = require('./phone-stage.cjs')
    browser = await chromium.launch({ executablePath: findChromium(), headless: true })
    const page = await browser.newPage({ viewport: SCREEN, hasTouch: true, isMobile: true, locale: 'zh-CN' })
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', req => {
      const u = new URL(req.url())
      if (/\.(tsx?|jsx?)$/.test(u.pathname)) loaded.set(u.pathname, u.pathname + u.search)
    })
    await page.addInitScript(() => {
      localStorage.setItem('forsion_tangu_onboarding_done', '1')
      localStorage.setItem('forsion_token', 'stage')
      localStorage.setItem('amadeus_vault_mode', 'local')
    })
    await stubApi(page, new Set())
    await page.goto(`http://localhost:${process.env.STAGE_PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.locator('.mb-shell').waitFor({ timeout: 35000 })
    await installChrome(page)
    await stage.space(page, 'amadeus')
    const file = 'Phone.db'
    await page.evaluate(async ({ file, pages, nav }) => {
      const { usePageStore } = await import(pages)
      await usePageStore.getState().restoreVault()
      if (usePageStore.getState().vaultRoot !== '/vault') throw new Error('未打开手机本机库')
      await window.amadeus.writeDatabase(file, {
        name: 'Phone', version: 2, columns: [{ id: 'name', name: 'Name', type: 'text' }],
        rows: [{ id: 'r1', cells: { name: 'Initial' } }],
      })
      await usePageStore.getState().refreshStructure()
      ;(await import(nav)).openDb(file)
    }, { file, pages: moduleUrl('../desktop/frontend/src/amadeus/store/pageStore.ts'), nav: moduleUrl('../desktop/frontend/src/amadeusNav.ts') })

    const cell = id => page.locator(`.amx-dbview [data-row="${id}"] [data-db-cell="name"]`)
    await cell('r1').getByText('Initial', { exact: true }).waitFor()
    await page.evaluate(async file => {
      const db = JSON.parse(await window.amadeus.readTextFile(file))
      db.rows.push({ id: 'external', cells: { name: 'External' } })
      await window.amadeus.writeTextFile(file, JSON.stringify(db))
    }, file)
    assert.equal(await cell('external').count(), 0, '编辑前界面应仍持有旧版')
    await cell('r1').locator('.amx-db-value-display').tap()
    const input = cell('r1').locator('.amx-db-input')
    await input.fill('Edited')
    await input.press('Enter')
    // waitForFunction 不等异步谓词，逐次读盘直到存上。
    const saved = () => page.evaluate(async file => JSON.parse(await window.amadeus.readTextFile(file)).rows, file)
    for (let i = 0; i < 40 && (await saved()).find(r => r.id === 'r1').cells.name !== 'Edited'; i++) await page.waitForTimeout(150)
    const rows = await saved()
    assert.deepEqual(rows.map(r => [r.id, r.cells.name]), [['r1', 'Edited'], ['external', 'External']])
    await cell('r1').getByText('Edited', { exact: true }).waitFor()
    await cell('external').getByText('External', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log('PASS 手机本机库：文件和界面都保留了改过的单元格和外部新增行')
  } finally {
    await browser?.close()
    await server.close()
  }
}

const deadline = setTimeout(() => { console.error('手机多维表台架超时'); process.exit(1) }, 58000)
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => clearTimeout(deadline))
