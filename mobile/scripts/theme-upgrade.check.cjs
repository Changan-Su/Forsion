/**
 * 手机端从 Genesis 1.0 升上来:真手机入口 + 单列壳,Chromium 手机视口,存储里预置老配置。
 * 量:首帧到稳定之后 <html> 上只出现过一组 语言 / 主题色 / 背景色 / 明暗;写回存储的值;挑过别的颜色的不动。
 *   node scripts/theme-upgrade.check.cjs            截图落 THEME_UPGRADE_OUT(缺省临时目录)
 */
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { chromium } = require('../../desktop/node_modules/playwright-core')
const { findChromium } = require('../../desktop/scripts/lib/find-chromium.cjs')
const { stubApi, installChrome, SCREEN } = require('./phone-stage.cjs')

const ROOT = path.resolve(__dirname, '..')
const OUT = process.env.THEME_UPGRADE_OUT || path.join(os.tmpdir(), 'forsion-theme-upgrade')
const PORT = Number(process.env.STAGE_PORT || 5296) // stubApi 只放行这个源的请求(phone-stage.cjs 的 URL_)
let failed = 0
const check = (name, ok, detail) => { if (!ok) failed++; console.log(ok ? 'PASS ' : 'FAIL ', name, ok ? '' : '| ' + JSON.stringify(detail)) }

/** [名字, 主题色, 背景色, 明暗, 期望主题色, 期望背景色] */
const CASES = [
  ['classic-dark', 'cream', 'cream', 'dark', 'genesis2', 'genesis2'],
  ['classic-light', 'cream', 'cream', 'light', 'genesis2', 'genesis2'],
  ['own-palette', 'coral', 'sage', 'dark', 'coral', 'sage'],
]

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const { createServer } = await import('vite')
  const server = await createServer({ root: ROOT, server: { port: PORT, strictPort: true } })
  await server.listen()
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  try {
    for (const [name, skin, bg, mode, wantSkin, wantBg] of CASES) {
      const context = await browser.newContext({ viewport: SCREEN, hasTouch: true, isMobile: true, locale: 'zh-CN' })
      await context.addInitScript(({ skin, bg, mode }) => {
        if (!sessionStorage.getItem('seeded')) {
          sessionStorage.setItem('seeded', '1')
          for (const [k, v] of Object.entries({
            forsion_tangu_onboarding_done: '1', forsion_token: 'stage', amadeus_vault_mode: 'local',
            forsion_theme_lang: 'lovable', forsion_theme_skin: skin, forsion_theme_bg: bg,
            forsion_theme: mode, forsion_theme_pref: mode, forsion_theme_retired_v1: '1',
          })) localStorage.setItem(k, v)
        }
        const seen = window.__axes = []
        const snap = () => {
          const d = document.documentElement?.dataset
          const v = d?.theme && `${d.theme}/${d.skin}/${d.bg}/${d.mode}`
          if (v && seen.at(-1) !== v) seen.push(v)
        }
        new MutationObserver(snap).observe(document, { attributes: true, subtree: true, childList: true, attributeFilter: ['data-theme', 'data-skin', 'data-bg', 'data-mode'] })
      }, { skin, bg, mode })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await stubApi(page, new Set())
      const read = () => page.evaluate(() => ({ seen: window.__axes, lang: localStorage.getItem('forsion_theme_lang'), skin: localStorage.getItem('forsion_theme_skin'), bg: localStorage.getItem('forsion_theme_bg'), pref: localStorage.getItem('forsion_theme_pref') }))
      const want = `genesis-2/${wantSkin}/${wantBg}/${mode}`
      for (const pass of ['first launch', 'relaunch']) {
        if (pass === 'first launch') await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded' })
        else await page.reload({ waitUntil: 'domcontentloaded' })
        await page.locator('.mb-shell').waitFor({ timeout: 180000 })
        await installChrome(page)
        await page.waitForTimeout(2500) // 磁盘主题合并和首轮 Space 外观重放都在这之内
        const got = await read()
        check(`${name}, ${pass}: ${want} from the first frame on`, got.seen.length === 1 && got.seen[0] === want, got)
        check(`${name}, ${pass}: stored`, got.lang === 'genesis-2' && got.skin === wantSkin && got.bg === wantBg && got.pref === mode, got)
      }
      await page.screenshot({ path: path.join(OUT, `${name}.png`) })
      check(`${name}: no page errors`, errors.length === 0, errors)
      await context.close()
    }
  } finally { await browser.close(); await server.close() }
  console.log('Screenshots:', OUT)
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  process.exitCode = failed ? 1 : 0
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
