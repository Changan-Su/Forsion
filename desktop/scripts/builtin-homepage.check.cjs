/**
 * 主页(内置插件 builtins/homepage)的端到端契约:真 Electron(out/ 构建)× 桩引擎 × 隔离 home。
 *
 *   1 没选过主页:进主页 = 自动建的「今日安排」,左栏没有「经典主页」这一项
 *   2 ⚠️老配置升级:存着 null(选过已删的经典主页)→ 今日安排;原来的摆放、前置 Space、壁纸偏好一个字节不动
 *   3 命令「编辑主页」进编辑布局
 *   4 自动建的那份被删:不自己重建,说「已经不在了」,点按钮才建新的
 *   5 解析不了的偏好:不改写它,点按钮能打开今日安排
 *   6 引擎不给存(旧引擎没有接口):有提示和重试,不是白屏;恢复后点重试就好
 *   7 关掉内置插件整条不见,开回来原样回来
 *
 * 用法:npm run build && npm run check:homepage(约 1 分钟)。SHOT=<目录> 另存截图。
 */
const fs = require('fs')
const path = require('path')
const { launch, boot, enterSpace, makeReporter } = require('./lib/uiux-electron.cjs')

const SHOT = process.env.SHOT
if (SHOT) fs.mkdirSync(SHOT, { recursive: true })
const R = makeReporter()
const check = R.check
const PLANNER = '今日安排.dashboard.md'
const LEGACY = {
  'forsion.homepage.widgets.desktop.v1': '{"left":["w_mine"],"center":["composer"],"row":[],"right":[]}',
  'forsion.homepage.pinned-spaces.v1': '["amadeus"]',
  'forsion.homepage.wallpaper.v1': '{"source":"image","motion":false}',
}

async function main() {
  const ctx = await launch({ tag: 'homepage', fixtures: { agents: [], sessions: [] } })
  const { app, win, stub } = ctx
  const homes = stub.state.homes.human
  const errors = []
  win.on('pageerror', (e) => errors.push(String(e)))
  const shot = async (name) => { if (SHOT) await win.screenshot({ path: path.join(SHOT, `${name}.png`) }) }
  const cards = () => win.locator('.home-grid .dash3-card').count()
  const planner = () => win.waitForSelector('.home-grid .dash3-card', { timeout: 15_000 }).then(() => true, () => false)
  const notice = () => win.locator('.home-notice').innerText({ timeout: 15_000 }).catch(() => '')
  /** 改本机状态再重载:重载后主页还是当前 Space。 */
  const reload = async (fn, arg) => {
    await win.evaluate(fn, arg)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
  }
  const prefs = () => win.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('forsion.home.default.')).map((k) => [k, localStorage.getItem(k)])))
  const setPrefs = (value) => { for (const k of Object.keys(localStorage)) if (k.startsWith('forsion.home.default.')) localStorage.setItem(k, value) }
  try {
    await boot(app, win, { space: 'home', width: 1440, height: 900 })
    check('1 没选过主页:打开今日安排', await planner() && homes.has(PLANNER), `cards=${await cards()} homes=${[...homes.keys()]}`)
    await win.locator('.dv-edge-toggle').first().click()
    await win.waitForSelector('.home-nav', { timeout: 5000 }).catch(() => {})
    const nav = await win.locator('.home-nav').innerText().catch(() => '')
    check('1 左栏有今日安排、没有经典主页', /今日安排/.test(nav) && !/经典主页/.test(nav), nav.replace(/\n+/g, ' / '))
    await shot('1-planner')

    await reload(({ legacy, set }) => {
      for (const [k, v] of Object.entries(legacy)) localStorage.setItem(k, v)
      eval(`(${set})`)('null')
    }, { legacy: LEGACY, set: String(setPrefs) })
    const opened = await planner()
    const after = await prefs()
    const kept = await win.evaluate((keys) => Object.fromEntries(keys.map((k) => [k, localStorage.getItem(k)])), Object.keys(LEGACY))
    check('2 选过经典主页的老配置升级后是今日安排,没有另建一份', opened && homes.size === 1 && Object.values(after).some((v) => /"automatic":true/.test(v)), JSON.stringify(after))
    check('2 旧的摆放、前置 Space、壁纸偏好原样留着', JSON.stringify(kept) === JSON.stringify(LEGACY), JSON.stringify(kept))
    await shot('2-upgraded')

    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    await win.locator('.cmd-input').fill('编辑主页')
    await win.locator('.cmd-item[data-command-id="edit-home"]').click()
    check('3 命令「编辑主页」进编辑布局', await win.locator('.home-grid .dash3-mode-btn.amx-pin-on').waitFor({ timeout: 5000 }).then(() => true, () => false))
    await win.locator('.home-grid .dash3-mode-btn').click()

    homes.clear()
    await reload(() => {})
    check('4 自动建的那份被删:说明白,不自己重建', /已经不在了/.test(await notice()) && homes.size === 0, await notice())
    await shot('4-gone')
    await win.locator('.home-notice button').click()
    check('4 点「打开今日安排」建新的', await planner() && homes.size === 1)

    await reload(setPrefs, '{')
    const bad = await notice()
    await win.locator('.home-notice button').click()
    check('5 解析不了的偏好:能打开今日安排,偏好不改写', !!bad && await planner() && ((v) => v.length > 0 && v.every((x) => x === '{'))(Object.values(await prefs())), bad)

    stub.state.noHomes = true
    await reload(setPrefs, 'null')
    const down = await notice()
    check('6 引擎不给存:有提示和重试,不是白屏', /未能打开今日安排/.test(down) && /重试/.test(down), down)
    await shot('6-failed')
    stub.state.noHomes = false
    await win.locator('.home-notice button').click()
    check('6 恢复后点重试就好', await planner())

    const toggle = (on) => win.evaluate((v) => {
      localStorage.setItem('builtin.home.enabled', v)
      window.dispatchEvent(new StorageEvent('storage', { key: 'builtin.home.enabled' }))
    }, on ? '1' : '0')
    await toggle(false)
    const gone = await win.waitForFunction(() => !document.querySelector('.home-workspace'), null, { timeout: 5000 }).then(() => true, () => false)
    check('7 关掉内置插件:主页整条不见', gone && !(await enterSpace(win, 'home', { timeout: 500 })))
    await toggle(true)
    check('7 开回来原样回来', await enterSpace(win, 'home') && await planner())
    check('页面无未捕获异常', errors.length === 0, errors.join(' | '))
  } catch (e) {
    check('台架跑完', false, String(e?.stack || e).slice(0, 600))
    await shot('fail')
  } finally { await ctx.close() }
  process.exit(R.summary() ? 1 : 0)
}
main()
