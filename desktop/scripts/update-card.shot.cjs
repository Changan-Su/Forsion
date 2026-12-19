/**
 * 更新卡片「已下好 + 有更新的版本(只提示)」的截图与几何:frontend/updatecard-harness.html(真 WhatsNewHost / ChangelogView + 生产 CSS,桩 window.tangu)。
 *   cd desktop && npx vite frontend --port 5317 --strictPort
 *   URL=http://localhost:5317/updatecard-harness.html OUT=<目录> node scripts/update-card.shot.cjs
 * 断言:提示文字和「改下最新版」在;「重启并安装」仍是唯一实心主按钮;按钮不被挤成两行(和主按钮一样高);页面不横向溢出。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { chromium } = require('playwright-core')

const BASE = process.env.URL || 'http://localhost:5317/updatecard-harness.html'
const OUT = process.env.OUT || path.join(os.tmpdir(), 'update-card-shots')
fs.mkdirSync(OUT, { recursive: true })

function exe() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const f = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(f)) return f
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE')
}

const results = []
const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`) }

;(async () => {
  const browser = await chromium.launch({ executablePath: exe(), headless: true })
  try {
    for (const lang of ['zh', 'en']) {
      for (const view of ['dialog', 'changelog']) {
        for (const width of [1280, 720]) {
          const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, locale: lang === 'en' ? 'en-US' : 'zh-CN' })
          await ctx.addInitScript((l) => { localStorage.setItem('tangu_locale', l) }, lang)
          const page = await ctx.newPage()
          const q = new URLSearchParams({ ...(lang === 'en' ? { lang: 'en' } : {}), ...(view === 'changelog' ? { view } : {}) })
          await page.goto(`${BASE}?${q}`)
          const label = lang === 'en' ? 'Get the latest' : '改下最新版'
          const btn = page.locator('button', { hasText: label })
          await btn.first().waitFor({ timeout: 20000 })
          const tag = `${view}-${lang}-${width}`
          const hint = lang === 'en' ? 'Version 2.15.4 is out' : '有更新的版本 2.15.4'
          check(`${tag}: hint text`, (await page.locator('.upd-newer').first().innerText()).includes(hint))
          check(`${tag}: one solid primary button in the actions`, (await page.locator('.upd-newer').first().locator('xpath=..').locator('.btn.primary').count()) === 1)
          // 窄窗底栏的按钮本来就加高到 42(触屏);和同一行的「重启并安装」一样高 = 没被挤成两行
          const box = await btn.first().boundingBox()
          const primary = await page.locator('.upd-newer').first().locator('xpath=..').locator('.btn.primary').first().boundingBox()
          check(`${tag}: button on one line`, !!box && !!primary && box.height <= primary.height + 1, box && primary && `h=${Math.round(box.height)} vs ${Math.round(primary.height)}`)
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
          check(`${tag}: no horizontal overflow`, !overflow)
          await page.screenshot({ path: path.join(OUT, `${tag}.png`) })
          await ctx.close()
        }
      }
    }
  } finally { await browser.close() }
  const bad = results.filter((r) => !r).length
  console.log(bad ? `${bad} FAILED` : `all ${results.length} passed`, '→', OUT)
  process.exit(bad ? 1 : 0)
})()
