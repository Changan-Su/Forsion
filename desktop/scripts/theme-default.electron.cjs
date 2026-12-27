/**
 * 缺省设计语言 = Genesis 2.0(12-12):真 Electron、隔离配置、真冷启动。
 *
 * 量四件事:
 *   1. 全新配置第一次启动就落在 genesis-2 / genesis2 / genesis2,并种好「换语言前的配色」= 经典(cream)。
 *   2. 首帧不闪:从首屏脚本(index.html)到 React 接管之后,<html> 上的 语言 × 主题色 × 背景色 只出现过一组值;
 *      首帧铺的底色就是 genesis2 那一面(暗 #1a1a1a / 亮 #f8f7f6)。浅色、深色各量一次(清掉主题键 = 从没选过语言)。
 *   3. 全新配置在设置里点「Soft」→ 落在经典配色(cream / cream),而不是带着 2.0 配色过去;列表里没有 Genesis 1.0。
 *   4. 存着 Genesis 1.0(lovable)的老配置关掉重开 → Genesis 2.0:经典配色一起换,挑过别的颜色的不动,首帧不闪。
 *
 * 跑(先 npx electron-vite build;量的是 out/ 产物):
 *   node ../../.claude/hooks/devlock.cjs run --vehicle=e2e --what=themedefault -- node scripts/theme-default.electron.cjs
 *   (worktree 里把 devlock 的路径换成仓根的)   截图:THEME_DEFAULT_SHOTS=<目录>,缺省临时目录
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { launch, boot, sleep, captureWindow, ROOT } = require('./lib/uiux-electron.cjs')

const shots = process.env.THEME_DEFAULT_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-theme-default-shots-'))
fs.mkdirSync(shots, { recursive: true })
let failed = 0
const check = (name, ok, detail) => {
  if (ok) console.log('PASS ', name)
  else { failed++; console.log('FAIL ', name, '|', JSON.stringify(detail)) }
}

/** 文档一创建就挂上,记 <html> 三根轴 + 首帧底色的每次变化(含首屏脚本那一下)。 */
const RECORDER = `(() => {
  const log = window.__themeLog = []
  const snap = (why) => {
    const r = document.documentElement
    if (!r) return
    log.push({ why, t: Math.round(performance.now()), theme: r.dataset.theme || '', skin: r.dataset.skin || '', bg: r.dataset.bg || '', mode: r.dataset.mode || '', inlineBg: r.style.background || '' })
  }
  const start = () => {
    snap('init')
    new MutationObserver(() => snap('mut')).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-skin', 'data-bg', 'data-mode', 'style'] })
  }
  if (document.documentElement) start()
  else document.addEventListener('readystatechange', start, { once: true })
})()`

const axes = (win) => win.evaluate(() => {
  const r = document.documentElement
  let stash = null
  try { stash = JSON.parse(localStorage.getItem('forsion_theme_palette_before_lang') || 'null') } catch { /* ignore */ }
  return { theme: r.dataset.theme, skin: r.dataset.skin, bg: r.dataset.bg, mode: r.dataset.mode, stash, storedLang: localStorage.getItem('forsion_theme_lang') }
})

/** 读记录:非空的 (theme, skin, bg) 组合去重。只有一组 = 没闪。 */
async function flashReport(win) {
  const log = await win.evaluate(() => window.__themeLog || [])
  const set = [...new Set(log.filter((e) => e.theme).map((e) => `${e.theme}/${e.skin}/${e.bg}/${e.mode}`))]
  const firstBg = (log.find((e) => e.inlineBg) || {}).inlineBg || ''
  return { tuples: set, firstBg, samples: log.length }
}

async function reloadAndSettle(win) {
  await win.reload({ waitUntil: 'domcontentloaded' })
  await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  await sleep(2500) // initThemes 合并磁盘主题 + 首轮 Space 外观重放都在这之内
}

async function main() {
  // ── 1. 真冷启动(全新配置,什么都没存)────────────────────────────────────
  const run = await launch({ tag: 'theme-default' })
  let { app, win } = run
  try {
    await win.waitForSelector('#root', { timeout: 30_000 })
    // #root 在 HTML 里本就有;registry 的启动解析(种配色存档)在 Tangu 入口加载完之后才跑,等它把语言存盘
    await win.waitForFunction(() => !!localStorage.getItem('forsion_theme_lang'), undefined, { timeout: 30_000 }).catch(() => {})
    const cold = await axes(win)
    check('cold start on a fresh profile lands on Genesis 2.0 with its palette', cold.theme === 'genesis-2' && cold.skin === 'genesis2' && cold.bg === 'genesis2', cold)
    check('cold start seeds the classic palette as the one to restore', cold.stash && cold.stash.skin === 'cream' && cold.stash.bg === 'cream', cold.stash)
    await boot(app, win)
    await captureWindow(app, path.join(shots, '1-fresh-cold-start.png'))

    // ── 2. 首帧不闪:清掉主题键(= 从没选过语言),深 / 浅各一次 ───────────────
    await app.context().addInitScript(RECORDER)
    for (const pref of ['dark', 'light']) {
      await win.evaluate((p) => {
        for (const k of Object.keys(localStorage)) if (k.startsWith('forsion_theme')) localStorage.removeItem(k)
        localStorage.setItem('forsion_theme_pref', p)
      }, pref)
      await reloadAndSettle(win)
      const r = await flashReport(win)
      const want = `genesis-2/genesis2/genesis2/${pref}`
      check(`fresh ${pref}: one theme tuple from first frame to settled (no flash)`, r.tuples.length === 1 && r.tuples[0] === want, r)
      const wantBg = pref === 'dark' ? 'rgb(26, 26, 26)' : 'rgb(248, 247, 246)'
      check(`fresh ${pref}: first-frame background is the Genesis 2.0 ${pref} base`, r.firstBg === wantBg, r.firstBg)
      await captureWindow(app, path.join(shots, `2-fresh-${pref}.png`))
    }

    // ── 3. 全新配置在设置里选 Soft → 经典配色 ─────────────────────────────────
    const settingsOpened = app.waitForEvent('window', { timeout: 20_000 }).catch(() => null)
    await win.keyboard.press('Meta+Comma')
    const settings = (await settingsOpened) || app.windows().at(-1)
    await settings.locator('.settings-nav').waitFor({ timeout: 30_000 })
    await settings.locator('.settings-nav-list button').filter({ hasText: '外观' }).click()
    await settings.locator('.settings-theme-language .theme-card').first().waitFor()
    const names = await settings.locator('.settings-theme-language .theme-name').allTextContents()
    check('language list: Genesis 2.0 first, Genesis 1.0 gone', names[0] === 'Genesis 2.0' && !names.includes('Genesis'), names)
    await settings.screenshot({ path: path.join(shots, '3-settings-languages.png') })
    await settings.locator('.settings-theme-language .theme-card').filter({ has: settings.locator('.theme-name', { hasText: /^Soft/ }) }).first().click()
    await win.waitForFunction(() => document.documentElement.dataset.theme === 'soft', undefined, { timeout: 10_000 }).catch(() => {})
    await sleep(800)
    const picked = await axes(win)
    check('picking Soft from the default lands on the classic palette', picked.theme === 'soft' && picked.skin === 'cream' && picked.bg === 'cream' && picked.storedLang === 'soft', picked)
    await settings.close().catch(() => {})

    // ── 4. 从 1.0 升上来:存着 lovable 的配置关掉重开 ─────────────────────────
    // [存着的主题色, 背景色, 升级后的主题色, 背景色]:经典配色一起换;挑过别的颜色的原样留着
    for (const [skin, bg, wantSkin, wantBg] of [['cream', 'cream', 'genesis2', 'genesis2'], ['coral', 'sage', 'coral', 'sage']]) {
      const label = `upgrade from Genesis 1.0 (${skin}/${bg})`
      await win.evaluate(([s, b]) => {
        for (const [k, v] of Object.entries({ forsion_theme_lang: 'lovable', forsion_theme_skin: s, forsion_theme_bg: b, forsion_theme_pref: 'dark', forsion_theme_retired_v1: '1' })) localStorage.setItem(k, v)
        localStorage.removeItem('forsion_theme_palette_before_lang')
      }, [skin, bg])
      await app.close()
      app = await electron.launch({ args: [`--user-data-dir=${run.userData}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: run.env })
      win = await app.firstWindow()
      await win.waitForSelector('#root', { timeout: 30_000 })
      await win.waitForFunction(() => localStorage.getItem('forsion_theme_lang') !== 'lovable', undefined, { timeout: 30_000 }).catch(() => {})
      const after = await axes(win)
      check(`${label}: lands on Genesis 2.0 and is stored`, after.theme === 'genesis-2' && after.skin === wantSkin && after.bg === wantBg && after.storedLang === 'genesis-2', after)
      // 首帧:重新存回旧值再刷新一次,这回带着记录器看
      await app.context().addInitScript(RECORDER)
      await win.waitForSelector('.dv-groupview', { timeout: 30_000 }).catch(() => {})
      await win.evaluate(([s, b]) => { for (const [k, v] of Object.entries({ forsion_theme_lang: 'lovable', forsion_theme_skin: s, forsion_theme_bg: b })) localStorage.setItem(k, v) }, [skin, bg])
      await reloadAndSettle(win)
      const r = await flashReport(win)
      check(`${label}: one theme tuple from first frame to settled (no flash)`, r.tuples.length === 1 && r.tuples[0] === `genesis-2/${wantSkin}/${wantBg}/dark`, r)
      await captureWindow(app, path.join(shots, `4-upgrade-${skin}.png`))
    }
  } finally {
    run.app = app
    await app.close().catch(() => {})
    await run.close()
  }
  console.log('Screenshots:', shots)
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  process.exitCode = failed ? 1 : 0
}

main().catch((e) => { console.error(e); console.error('Screenshots:', shots); process.exitCode = 1 })
