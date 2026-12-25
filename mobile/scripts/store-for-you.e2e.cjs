/** The store's "For you" group on the real phone bundle: `npm run build && node scripts/store-for-you.e2e.cjs`.
 * mobile/dist in a phone-sized headless Chromium; the store catalog and the engine's shortlist are played by page.route.
 * STORE_ITEMS=<items.json> ({items: […]}) uses another catalog, CHROMIUM_EXE another browser. Screenshots go to SHOT_DIR (default: a new temp folder). */
const fs = require('fs'), os = require('os'), path = require('path')
const { startPreview } = require('./lib/preview.cjs')
const { chromium } = (() => { try { return require('playwright-core') } catch { return require(path.resolve(__dirname, '../../desktop/node_modules/playwright-core')) } })()
const root = path.resolve(__dirname, '..'), out = process.env.SHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'store-for-you-'))
const sample = (id, name, zh) => ({ id, name, type: 'amadeus-plugin', source: 'zip', installSlug: id, author: 'Sample Studio', summary: zh, description: zh, tags: [], downloads: 1, latestVersion: '1.0.0', publisher: 'official', storefront: { zh, en: zh } })
const ITEMS = process.env.STORE_ITEMS ? JSON.parse(fs.readFileSync(process.env.STORE_ITEMS, 'utf8')).items
  : [sample('minutes', 'Minutes', '录音整理成纪要'), sample('cards', 'Flash Cards', '把笔记做成闪卡'), sample('formula', 'Formula', '快速输入公式'), sample('map', 'Mind Map', '把提纲连成导图'), sample('bills', 'Bills', '看收支'), sample('reader', 'Reader', '在 PDF 上批注')]
const WHY = [[/录音/, '你常整理会议和录音'], [/闪卡/, '你在分组背考研单词'], [/公式/, '你最近在推导和整理公式'], [/导图/, '你常把内容梳理成提纲'], [/PDF/, '你最近在读论文']]
const picks = WHY.flatMap(([words, reason]) => { const c = ITEMS.find((i) => words.test(i.storefront?.zh || '')); return c ? [{ id: c.id, reason }] : [] })

async function main() {
  const preview = await startPreview(root), fails = []
  let browser
  const check = (ok, name, extra = '') => { if (!ok) fails.push(name); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra && `  | ${extra}`}`) }
  try {
    await preview.ready()
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(process.env.CHROMIUM_EXE ? { executablePath: process.env.CHROMIUM_EXE } : {}) })
    let delay = 0
    for (const theme of ['light', 'dark']) {
      const engine = { on: true, canTurnOn: false, picks, madeAt: Date.now() - 86_400_000, making: false, model: '', dismissed: [] }
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'zh-CN' })
      await ctx.addInitScript((t) => { for (const [k, v] of Object.entries({ forsion_tangu_onboarding_done: '1', forsion_token: 'e2e', forsion_theme_pref: t })) localStorage.setItem(k, v) }, theme)
      const page = await ctx.newPage()
      const json = (r, body, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) })
      await page.route((u) => u.origin !== new URL(preview.url).origin, (r) => r.abort()) // no update notice from the live site
      await page.route('**/auth/me', (r) => json(r, { username: 'e2e' }))
      await page.route('**/api/**', (r) => r.abort())
      await page.route('**/api/market/items*', (r) => json(r, { items: new URL(r.request().url()).searchParams.get('type') === 'automation' ? [] : ITEMS }))
      await page.route('**/agent/store/**', async (r) => {
        if (delay) await new Promise((done) => setTimeout(done, delay))
        const url = r.request().url(), body = r.request().postDataJSON() || {}, id = /dismissed\/([^/?]+)/.exec(url)?.[1]
        if (url.endsWith('/suggestions')) { engine.on = body.on; return json(r, { on: engine.on }) }
        if (id) { engine.dismissed = body.dismissed ? [id, ...engine.dismissed] : engine.dismissed.filter((x) => x !== id); return json(r, { dismissed: engine.dismissed }) }
        return json(r, engine.on ? engine : { ...engine, picks: [] })
      })
      const shot = async (name) => { await page.waitForTimeout(600); await page.screenshot({ path: path.join(out, `phone-${name}-${theme}.png`) }) }
      await page.goto(preview.url); await page.waitForSelector('.mb-topbar [aria-label="more"]', { timeout: 30_000 }); await page.locator('#tangu-splash').waitFor({ state: 'hidden' })
      await page.locator('.mb-topbar [aria-label="more"]').tap(); await page.locator('.mb-sheet [data-ribbon-id="rb-market"]').tap()
      const group = page.locator('[data-for-you]'), cards = group.locator('.mk-card')
      await group.waitFor({ timeout: 15_000 })
      const got = await page.evaluate(() => ({ group: document.querySelectorAll('[data-for-you] .mk-card').length, all: new Set([...document.querySelectorAll('.mk-discover .mk-card')].map((c) => c.dataset.listId)).size, over: document.documentElement.scrollWidth - innerWidth }))
      check(got.group === 3 && got.over <= 0, `${theme}: three picks in one column, nothing wider than the screen`, JSON.stringify(got))
      check(await group.locator('.mk-not-interested').first().evaluate((e) => getComputedStyle(e).display) !== 'none', `${theme}: "Not interested" is visible without hovering`)
      await shot('for-you')
      const first = await cards.first().getAttribute('data-list-id')
      await group.locator('[data-for-you-dismiss]').first().tap(); await page.locator(`[data-for-you] [data-list-id="${first}"]`).waitFor({ state: 'detached' })
      check(engine.dismissed.length === 1 && await cards.count() === 3, `${theme}: turned down, and the fourth pick moves up`)
      await group.locator('[data-for-you-settings]').tap(); const dialog = page.locator('[data-for-you-dialog]'); await dialog.waitFor()
      await shot('settings')
      await dialog.locator('[data-for-you-switch]').tap(); await group.waitFor({ state: 'detached' })
      check(await dialog.locator('[data-for-you-switch]').isDisabled(), `${theme}: from the phone it only switches off`)
      if (theme === 'light') { // a slow link: not on the first visit, but there on the next
        delay = 1500; engine.on = true; engine.dismissed = []
        await page.reload(); await page.waitForSelector('.mb-topbar [aria-label="more"]'); await page.locator('#tangu-splash').waitFor({ state: 'hidden' })
        const open = async () => { await page.locator('.mb-topbar [aria-label="more"]').tap(); await page.locator('.mb-sheet [data-ribbon-id="rb-market"]').tap(); await page.locator('.mk-discover .mk-card').first().waitFor(); await page.waitForTimeout(2000) }
        await open(); const once = await group.count()
        await page.locator('[data-mobile-market] .settings-back').first().tap(); await page.locator('[data-mobile-market]').waitFor({ state: 'detached' })
        await open(); check(once === 0 && await cards.count() === 3, 'slow link: the list never moves a page already shown, and is there on the next visit', `${once} → ${await cards.count()}`)
        delay = 0
      }
      await ctx.close()
    }
  } finally { await browser?.close(); preview.kill() }
  console.log(`screenshots: ${out}`)
  if (fails.length) { console.error(`${fails.length} failed`); process.exitCode = 1 }
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
