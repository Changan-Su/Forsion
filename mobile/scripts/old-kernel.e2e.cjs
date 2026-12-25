/**
 * 旧内核(Chrome / 系统 WebView 128 以前)上,弹窗和菜单还在不在屏里、贴不贴锚点(src/legacyZoom.ts)。
 *
 * 手机页面有 CSS zoom(1.15)。旧内核没有 `currentCSSZoom`,取到的矩形是「屏上的位置 ÷ 累计 zoom」;不补的话占满窗口的弹窗
 * 宽出 15%,关闭钮在屏幕外。这里在当前的 Chromium 里把口径改回旧的(PREPARE),同一套操作再在不改的
 * Chromium 里走一遍,逐个比屏上的位置:两边必须一样,都在屏里,都贴着锚点。
 *
 * 口径照 WebView 124.0.6367.219 实测:body 1.15 里 `left:100px` 的 fixed 元素报 100(屏上 115),里面再套一层 1.15 的子元素报
 * 86.96;Range 按文字所在的元素除。第一条检查核对模拟得像不像。真 WebView 上的位置仍要在模拟器上看(README「旧内核」)。
 *
 * 用法:npm run build && npm run e2e:oldkernel      # 约 40 秒;截图在 outputs/old-kernel/
 */
const fs = require('node:fs')
const path = require('node:path')
const { startPreview } = require('./lib/preview.cjs')
const { chromium } = (() => {
  try { return require('playwright-core') } catch { /* mobile 不单独装,用 desktop 的 */ }
  return require(path.resolve(__dirname, '../../desktop/node_modules/playwright-core'))
})()

const ROOT = path.resolve(process.env.MOBILE_ROOT || path.join(__dirname, '..')) // 指到另一份 mobile/(带 dist)可以量别的构建
const OUT = path.join(ROOT, 'outputs/old-kernel')
/** 量哪些面:[记录名, 说法, 它的按钮]。 */
const SURFACES = [
  ['dialog', '「软件更新」弹窗'], ['close', '「软件更新」的关闭钮'], ['menu', '「更多操作」菜单', 'menuAt'],
  ['dropdown', '设置里的模型下拉', 'dropdownAt'], ['zoomed', '界面大小改到 1.3 之后的下拉', 'zoomedAt'],
  ['row', '模型一行的「⋯」菜单(传裸坐标)', 'rowAt'], ['settings', '设置里「清空回收站」的遮罩'], ['settingsPanel', '「清空回收站」弹窗'],
]
const SIZES = [['phone', 412, 839], ['tablet', 800, 1216]] // 竖着拿的平板也是手机布局

/** 先于页面脚本执行。先留下原生的读法(`__box` = 屏上的真实位置),再按需要改成旧口径 —— 两步写在一段里,
 *  Playwright 不保证多段 initScript 的先后。 */
const PREPARE = (old) => {
  const native = Element.prototype.getBoundingClientRect
  window.__box = (el) => native.call(el)
  if (!old) return
  const zoom = Object.getOwnPropertyDescriptor(Element.prototype, 'currentCSSZoom').get
  delete Element.prototype.currentCSSZoom
  const div = (r, z) => new DOMRect(r.x / z, r.y / z, r.width / z, r.height / z)
  const first = (range) => { const node = range.startContainer.childNodes[range.startOffset] ?? range.startContainer; return node.nodeType === 1 ? node : node.parentElement }
  for (const [proto, of] of [[Element.prototype, (el) => el], [Range.prototype, first]]) {
    const box = proto.getBoundingClientRect, boxes = proto.getClientRects
    const by = (target) => { const el = of(target); return (el && zoom.call(el)) || 1 }
    proto.getBoundingClientRect = function () { return div(box.call(this), by(this)) }
    proto.getClientRects = function () { const z = by(this), out = Array.from(boxes.call(this), (r) => div(r, z)); out.item = (i) => out[i] ?? null; return out }
  }
}

const json = (body) => (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
const MODELS = { models: Array.from({ length: 14 }, (_, i) => ({ id: `e2e/m${i}`, name: `Model ${i}`, provider: 'e2e', source: 'forsion', modelType: 'llm' })), directProviders: [], defaultModelId: null }

/** 走一遍,返回每个面在屏上的位置。 */
async function walk(browser, url, [name, width, height], old) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' })
  await ctx.addInitScript(PREPARE, old)
  await ctx.addInitScript(() => {
    for (const [k, v] of Object.entries({ forsion_tangu_onboarding_done: '1', forsion_token: 'e2e-old-kernel', tangu_locale: 'zh', forsion_theme_pref: 'light' })) localStorage.setItem(k, v)
  })
  const page = await ctx.newPage()
  page.setDefaultTimeout(12000)
  await page.route('**/api/**', (r) => r.abort())
  await page.route('**/api.github.com/**', (r) => r.abort())
  await page.route('**/auth/me', json({ username: 'e2e' }))
  await page.route('**/api/agent/models*', json(MODELS))
  await page.route('**/api/agent/trash*', json({ days: 30, entries: [{ id: 't1', kind: 'skill', ref: 'old-skill', name: 'Old skill', deletedAt: Date.now() - 6e4, size: 2048, restorer: 'engine', items: [] }] }))
  await page.route('**/website/config', json({ platforms: { android: { version: '99.0.0', filename: 'Forsion-Tangu-99.0.0-android.apk' } } }))
  await page.route('**/website/releases', json({ releases: [{ version: '99.0.0', date: '2026-12-09', markdown: { zh: '## 更新\n\n正文。', en: '## Update\n\nText.' } }] }))
  const seen = {}
  const shot = (what) => page.screenshot({ path: path.join(OUT, `${name}-${old ? 'old' : 'new'}-${what}.png`) })
  const wait = (sel) => page.locator(sel).first().waitFor({ state: 'visible' })
  /** 入场动画停了再量。 */
  const box = (sel) => page.evaluate(async (sel) => {
    const el = [...document.querySelectorAll(sel)].find((e) => window.__box(e).width) // 只要画出来的那一个
    let was = ''
    for (let i = 0; i < 40; i++) {
      const r = window.__box(el), now = [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 10) / 10)
      if (String(now) === was) return now
      was = String(now)
      await new Promise((ok) => setTimeout(ok, 60))
    }
    throw new Error(`${sel} 一直在动`)
  }, sel)
  /** Playwright 的可点性判定在 zoom 下失真,直接派发点击。 */
  const click = (sel, text) => page.evaluate(([sel, text]) => {
    const el = [...document.querySelectorAll(sel)].find((e) => window.__box(e).width && (!text || e.textContent.includes(text)))
    if (!el) throw new Error(`没有 ${sel} ${text ?? ''}`)
    el.scrollIntoView({ block: 'center' }); el.click()
  }, [sel, text])
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await wait('.wn-modal')
    seen.kernel = await page.evaluate(() => {
      const host = document.createElement('div'), inner = document.createElement('i')
      host.style.cssText = 'position:fixed;left:100px;top:100px;width:100px;height:40px'
      inner.style.cssText = 'position:absolute;zoom:1.15;left:0;top:20px;width:50px;height:20px'
      host.append(inner); document.body.append(host)
      const row = (r) => [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100)
      const out = { screen: row(window.__box(host)), app: row(host.getBoundingClientRect()), appInner: row(inner.getBoundingClientRect()), screenInner: row(window.__box(inner)), zoom: [host, inner].map((e) => Math.round((e.currentCSSZoom ?? 0) * 1e4) / 1e4) }
      host.remove()
      return out
    })
    seen.dialog = await box('.wn-modal'); seen.close = await box('.wn-modal .icon-btn[aria-label="关闭"]')
    await click('.wn-more'); await wait('.wn-menu')
    seen.menu = await box('.wn-menu'); seen.menuAt = await box('.wn-more'); await shot('update')
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.locator('.wn-modal').waitFor({ state: 'detached' })

    await click('.mb-topbar [aria-label="left panel"]'); await page.waitForTimeout(500)
    await click('.mb-drawer--left .mb-icon-btn[aria-label="settings"]'); await wait('.settings-mobile-row')
    await click('.settings-mobile-row', '选择默认模型'); await click('.settings-mobile-subrow', '默认模型')
    await wait('.model-select-btn')
    await click('.model-select-btn'); await wait('.model-select-menu')
    seen.dropdown = await box('.model-select-menu'); seen.dropdownAt = await box('.model-select-btn'); await shot('dropdown')
    await page.keyboard.press('Escape'); await page.locator('.model-select-menu').waitFor({ state: 'detached' })
    // 开着页面改「界面大小」:缓存的 zoom 要作废
    await page.evaluate(() => { document.body.style.zoom = '1.3'; document.documentElement.style.setProperty('--uiz', '1.3'); window.dispatchEvent(new Event('forsion:uizoom')) })
    await click('.model-select-btn'); await wait('.model-select-menu')
    seen.zoomed = await box('.model-select-menu'); seen.zoomedAt = await box('.model-select-btn')
    await page.keyboard.press('Escape'); await page.locator('.model-select-menu').waitFor({ state: 'detached' })
    await page.evaluate(() => { document.body.style.zoom = '1.15'; document.documentElement.style.setProperty('--uiz', '1.15'); window.dispatchEvent(new Event('forsion:uizoom')) })

    await click('.settings-mobile-detail-head button'); await wait('.settings-mobile-subrow')
    await click('.settings-mobile-subrow', '模型与服务'); await wait('.model-lib-controls [aria-haspopup="menu"]')
    await click('.model-lib-controls [aria-haspopup="menu"]'); await wait('.capability-menu')
    seen.row = await box('.capability-menu'); seen.rowAt = await box('.model-lib-controls [aria-expanded="true"]'); await shot('row-menu')
    await click('.model-lib-controls [aria-expanded="true"]'); await page.locator('.capability-menu').waitFor({ state: 'detached' }) // 触屏上焦点不进菜单,Esc 收不掉
    await click('.settings-mobile-detail-head button'); await wait('.settings-mobile-row')
    await click('.settings-mobile-row', '回收站'); await wait('.trash-foot button'); await click('.trash-foot button'); await wait('.dialog')
    seen.settings = await box('.dialog-overlay'); seen.settingsPanel = await box('.dialog'); await shot('settings-dialog')
    return seen
  } catch (e) {
    await shot('stopped').catch(() => {})
    throw new Error(`${name} ${old ? '旧' : '现行'}口径:${e.message.replace(/\s+/g, ' ').slice(0, 200)}(截图 ${name}-${old ? 'old' : 'new'}-stopped.png)`)
  } finally { await ctx.close() }
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) { console.error('✗ 没有 dist/,先跑 npm run build'); process.exit(1) }
  fs.mkdirSync(OUT, { recursive: true })
  const preview = await startPreview(ROOT)
  let browser, bad = 0
  const check = (name, ok, detail) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  | ${detail}`) }
  try {
    await preview.ready()
    browser = await chromium.launch()
    for (const size of SIZES) {
      const [name, w, h] = size
      const [now, old] = await Promise.all([walk(browser, preview.url, size, false), walk(browser, preview.url, size, true)])
      const near = (a, b, by = 1) => a.every((n, i) => Math.abs(n - b[i]) <= by)
      if (process.argv.includes('--print')) console.log(JSON.stringify({ now, old }, null, 1))
      const k = old.kernel
      check(`${name} 页面看到的矩形是屏上的位置,currentCSSZoom 是累计值`, near(k.app, k.screen, 0.1) && near(k.appInner, k.screenInner, 0.1) && near(k.zoom, [1.15, 1.3225], 0.001), JSON.stringify(k))
      for (const [what, title, at] of SURFACES) {
        const [l, t, r, b] = old[what]
        check(`${name} ${title}:在屏里`, l >= -1 && t >= -1 && r <= w + 1 && b <= h + 1, `${old[what]}(屏 ${w}×${h})`)
        check(`${name} ${title}:和现行内核同一个位置`, near(old[what], now[what]), `旧 ${old[what]} / 现行 ${now[what]}`)
        if (at) check(`${name} ${title}:贴着按钮`, l < old[at][2] && r > old[at][0] && Math.min(Math.abs(t - old[at][3]), Math.abs(b - old[at][1])) <= 10, `按钮 ${old[at]}`)
      }
    }
    console.log(bad ? `\n${bad} 条没过` : '\n全过')
  } finally {
    await browser?.close().catch(() => {})
    preview.kill()
  }
  process.exit(bad ? 1 : 0)
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1) })
