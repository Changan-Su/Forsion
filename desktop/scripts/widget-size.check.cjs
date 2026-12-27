/**
 * 插件列表卡三档(小 / 中 / 大,2026-12-19 用户改定:三档落在仪表盘主页)的真 Electron 检查。
 * 真 Electron(out/ 构建)× 桩引擎 × 临时家目录里装一个测试插件 size-probe:
 *   legacy = 没写 sizes 的老卡(15 行、两组、有底栏),宿主按档截;aware = 写了 sizes ["s","l"] 的卡,把收到的 { size, surface } 写进行里。
 * 主页 = 库里一块仪表盘(Dashboards/尺寸.dashboard.md,两张卡都是「大」6×5,夹具用真 widgetBoard 写)。
 *   S1 打开:两张都按大档画;legacy 12 行 + 分组 + 底栏;aware 收到 size=l surface=dashboard;只是打开 → 文件一个字节不动、旧主页的摆放不写
 *   S2 编辑布局 → 卡片菜单改档:legacy 小(第一行放大 + 还有 14 条)、中(4 行、不画分组、还有 11 条);aware 菜单里只有它声明的档,改小后收到 size=s
 *   S3 亮 / 暗各截一张;110% 缩放下列表不越出卡
 *   S4 重启:档还在(文件里存的格子)
 *   S5 forsion://widget/<主页卡 id>(macOS 桌面小组件点按):先切走,点链接 → 回到仪表盘主页,那张卡闪一下
 * 截图进 OUT(缺省 ../../outputs/widget-size)。
 *
 * 用法(cd desktop;先 npx electron-vite build):
 *   node <Forsion 仓根>/.claude/hooks/devlock.cjs run --vehicle=e2e --what="小组件三档" --eta=3 -- node scripts/widget-size.check.cjs
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const electron = require('./lib/launch-electron.cjs')
const { ROOT, launch, boot, sleep, makeReporter, captureWindow } = require('./lib/uiux-electron.cjs')

const OUT = path.resolve(process.env.OUT || path.join(__dirname, '../../outputs/widget-size'))
const BOARD = 'Dashboards/尺寸.dashboard.md'
const OLD_LAYOUT_KEY = 'forsion.homepage.widgets.desktop.v1'
const R = makeReporter()
const check = R.check

function writePlugin(home) {
  const dir = path.join(home, 'plugins', 'size-probe')
  const card = (id, extra) => {
    fs.mkdirSync(path.join(dir, 'widgets', id), { recursive: true })
    fs.writeFileSync(path.join(dir, 'widgets', id, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id, title: id === 'legacy' ? '老卡' : '新卡', titleEn: id, layout: 'list', ...extra }))
  }
  card('legacy', {})
  card('aware', { sizes: ['s', 'l'], defaultSize: 'l' })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'size-probe', name: '尺寸探针', version: '1.0.0', minAppVersion: '0.0.1', widgets: ['widgets/legacy', 'widgets/aware'] }))
  fs.writeFileSync(path.join(dir, 'main.js'), `
    const probe = window.__sizeProbe = { calls: [] }
    const rows = Array.from({ length: 15 }, (_, i) => ({ id: 'r' + i, title: '第' + (i + 1) + '条', time: (8 + i) + ':00', group: i < 5 ? '今天' : '明天' }))
    ctx.widgets.provide('legacy', async (p) => { probe.calls.push(['legacy', p]); return { rows, footer: '底栏 15 条' } })
    ctx.widgets.provide('aware', async (p) => { probe.calls.push(['aware', p]); return { rows: [{ id: 'a', title: 'aware size=' + p.size + ' surface=' + p.surface }] } })
  `)
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  let boardFile = ''
  let boardBytes = ''
  const ctx = await launch({
    tag: 'widget-size', fixtures: { agents: [], sessions: [] },
    beforeLaunch: ({ home, vault }) => {
      writePlugin(home)
      boardFile = path.join(vault, BOARD)
      fs.mkdirSync(path.dirname(boardFile), { recursive: true })
      execFileSync(process.execPath, [path.join(ROOT, 'node_modules/vite-node/vite-node.mjs'), path.join(__dirname, 'lib/widget-size-board.ts'), boardFile, 'size-probe', 'legacy', 'aware'], { cwd: ROOT, stdio: 'inherit' })
      boardBytes = fs.readFileSync(boardFile, 'utf8')
    },
    stubOverride: async (req) => {
      if (req.path === '/agent/widgets' && req.method === 'GET') return { widgets: [] }
    },
  })
  let { app, win } = ctx
  const vault = path.dirname(path.dirname(boardFile))
  const roots = [null, '', vault, fs.realpathSync(vault)]
  const pointHome = () => win.evaluate(({ roots, name }) => {
    for (const r of roots) localStorage.setItem('forsion.home.default.' + JSON.stringify(['', r]), JSON.stringify({ vault: true, owner: 'human', name }))
  }, { roots, name: BOARD })
  const card = (key) => win.locator(`.dash3-card[data-key="${key}"]`).first()
  const tierOf = (key) => card(key).locator('.wgt-plugin-list').getAttribute('data-widget-tier').catch(() => null)
  const waitTier = async (key, tier) => { for (let i = 0; i < 40; i++) { if (await tierOf(key) === tier) return true; await sleep(250) } return false }
  const legacy = async () => card('1').evaluate((el) => ({
    rows: el.querySelectorAll('.hp-wl-row').length,
    hero: el.querySelectorAll('.hp-wl-row.hero').length,
    groups: el.querySelectorAll('.hp-wl-group').length,
    foot: el.querySelector('.hp-wl-foot')?.textContent ?? '',
  }))
  const awareText = () => card('2').innerText().catch(() => '')
  const pickSize = async (key, dim) => {
    await card(key).hover()
    await card(key).locator('.dash3-card-more').click()
    await sleep(300)
    const items = await win.evaluate(() => [...document.querySelectorAll('.dash-add-menu .dash3-size-dim')].map((s) => s.textContent))
    if (dim) await win.locator('.dash-add-menu button', { has: win.locator('.dash3-size-dim', { hasText: dim }) }).first().click()
    else await win.locator('.dash-menu-scrim').click()
    await sleep(500)
    return items
  }
  const openHome = async () => {
    await win.waitForSelector('.home-grid .dash3-card', { timeout: 60_000 })
    await win.waitForSelector('.dash3-card[data-key="2"] .wgt-plugin-list .hp-wl-row', { timeout: 30_000 })
    await sleep(800)
  }
  try {
    await boot(app, win, { space: 'home', width: 1512, height: 950 })
    await pointHome()
    await win.reload({ waitUntil: 'domcontentloaded' })
    await openHome()

    // ── S1 打开 ──
    check('S1 主页是那块仪表盘,两张插件列表卡都画出来', await win.locator('.home-grid .wgt-plugin-list').count() === 2)
    check('S1 两张初始都是大档', await tierOf('1') === 'l' && await tierOf('2') === 'l', `${await tierOf('1')} ${await tierOf('2')}`)
    let L = await legacy()
    check('S1 老卡大档:12 行 + 分组 + 底栏', L.rows === 12 && L.groups === 2 && L.foot === '底栏 15 条' && L.hero === 0, JSON.stringify(L))
    check('S1 新卡收到 { size: l, surface: dashboard }', (await awareText()).includes('aware size=l surface=dashboard'))
    check('S1 只是打开:仪表盘文件一个字节不动', fs.readFileSync(boardFile, 'utf8') === boardBytes)
    check('S1 只是打开:旧主页的摆放不写', (await win.evaluate((k) => localStorage.getItem(k), OLD_LAYOUT_KEY)) === null)
    await win.mouse.move(4, 4)
    await sleep(4000) // 重载后的启动画面淡出
    await captureWindow(app, path.join(OUT, 'a-light-large.png'))

    // ── S2 改档 ──
    await win.locator('.dash3-mode-btn').first().click()
    await sleep(600)
    const legacyMenu = await pickSize('1', '3×2')
    check('S2 老卡(没写 sizes)菜单里五档都有', ['3×2', '4×3', '6×3', '6×5', '12×4'].every((d) => legacyMenu.includes(d)), JSON.stringify(legacyMenu))
    check('S2 老卡改小 → 小档', await waitTier('1', 's'))
    L = await legacy()
    check('S2 老卡小档:第一行放大 + 还有 14 条', L.rows === 1 && L.hero === 1 && L.foot === '还有 14 条' && L.groups === 0, JSON.stringify(L))
    await win.mouse.move(4, 4); await sleep(400)
    await captureWindow(app, path.join(OUT, 'a2-light-small.png'))
    // 中档用 4×3:它恰好是这张卡的缺省档。选了就算定过(dashboard3s:),仪表盘不再按「没动过」把它自动换成小档
    await pickSize('1', '4×3')
    check('S2 老卡改中(4×3,= 缺省档)→ 中档,不被自动换回小档', await waitTier('1', 'm'))
    L = await legacy()
    check('S2 老卡中档:4 行、不画分组、还有 11 条', L.rows === 4 && L.groups === 0 && L.foot === '还有 11 条' && L.hero === 0, JSON.stringify(L))
    const awareMenu = await pickSize('2', '3×2')
    check('S2 新卡菜单只列它声明的档(小 3×2、大 6×5 / 12×4)', JSON.stringify(awareMenu) === JSON.stringify(['3×2', '6×5', '12×4']), JSON.stringify(awareMenu))
    check('S2 新卡改小 → 收到 size=s', await waitTier('2', 's') && (await (async () => { for (let i = 0; i < 20; i++) { if ((await awareText()).includes('size=s')) return true; await sleep(250) } return false })()))
    await win.locator('.dash3-mode-btn').first().click()
    await sleep(1500)
    const saved = fs.readFileSync(boardFile, 'utf8')
    check('S2 改档写进那块仪表盘(格子:老卡 4×3、新卡 3×2;两张都记成定过档)', /"1": \[ \d+, 4, 3 \]/.test(saved) && /dashboard3s: \[ "1", "2" \]/.test(saved) && /"2": \[ \d+, 3, 2 \]/.test(saved), (saved.match(/dashboard3:[\s\S]*?---/) || [''])[0].replace(/\n/g, ' '))
    check('S2 仍是两张卡、引用原样', (saved.match(/component: size-probe\/(legacy|aware)/g) || []).length === 2)
    await win.mouse.move(4, 4)
    await captureWindow(app, path.join(OUT, 'b-light-sm-md.png'))

    // ── S3 暗色、110% ──
    const setTheme = async (v) => {
      await win.evaluate((v) => { for (const k of ['forsion_theme_pref', 'forsion_theme']) { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) } }, v)
      await win.reload({ waitUntil: 'domcontentloaded' })
      await openHome()
    }
    await setTheme('dark')
    check('S3 暗色:主题切到暗色、两张卡照旧按档画', await win.evaluate(() => document.documentElement.classList.contains('dark')) && await tierOf('1') === 'm' && await tierOf('2') === 's')
    await win.mouse.move(4, 4)
    await sleep(4000) // 重载后的启动画面淡出
    await captureWindow(app, path.join(OUT, 'c-dark-sm-md.png'))
    await setTheme(null)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.1))
    await sleep(1200)
    const spill = await win.evaluate(() => [...document.querySelectorAll('.dash3-card')].map((c) => {
      const list = c.querySelector('.wgt-plugin-list')
      if (!list) return null
      const a = c.getBoundingClientRect(), b = list.getBoundingClientRect()
      return { key: c.dataset.key, out: b.right > a.right + 1 || b.bottom > a.bottom + 1 || list.scrollWidth > list.clientWidth + 1 }
    }).filter(Boolean))
    check('S3 110% 缩放:列表不越出卡、不横向溢出', spill.length === 2 && spill.every((s) => !s.out), JSON.stringify(spill))
    await captureWindow(app, path.join(OUT, 'd-zoom110.png'))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1))

    // ── S4 重启 ──
    await app.close()
    app = await electron.launch({ args: [`--user-data-dir=${ctx.userData}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: ctx.env })
    win = await app.firstWindow()
    await boot(app, win, { space: null, width: 1512, height: 950 })
    await openHome()
    check('S4 重启后档还在:老卡中、新卡小', await waitTier('1', 'm') && await waitTier('2', 's'), `${await tierOf('1')} ${await tierOf('2')}`)
    check('S4 重启后旧主页的摆放仍没写', (await win.evaluate((k) => localStorage.getItem(k), OLD_LAYOUT_KEY)) === null)
    await captureWindow(app, path.join(OUT, 'e-after-restart.png'))

    // ── S5 系统桌面小组件点按(forsion://widget/<主页卡 id>)落到仪表盘主页:先切走,再点 → 回主页、那张卡闪一下 ──
    const link = (url) => app.evaluate(({ app }, u) => { app.emit('open-url', { preventDefault() {} }, u) }, url)
    check('S5 仪表盘卡带主页卡 id(老卡 = plugin:size-probe/legacy)', await card('1').evaluate((el) => el.closest('[data-dash-home-id]')?.getAttribute('data-dash-home-id')) === 'plugin:size-probe/legacy')
    await link('forsion://space/tangu')
    const away = await (async () => { for (let i = 0; i < 40; i++) { if (await win.evaluate(() => localStorage.getItem('forsion_tangu_active_space')) === 'tangu') return true; await sleep(250) } return false })()
    await link(`forsion://widget/${encodeURIComponent('plugin:size-probe/legacy')}`)
    let flashed = null
    for (let i = 0; i < 60 && !flashed; i++) {
      flashed = await win.evaluate(() => {
        const el = document.querySelector('.amx-block-flash')
        return el ? { key: el.getAttribute('data-key'), home: el.getAttribute('data-dash-home-id'), space: localStorage.getItem('forsion_tangu_active_space') } : null
      })
      if (!flashed) await sleep(100)
    }
    check('S5 切走后点小组件链接 → 回到主页,仪表盘上那张老卡闪一下', away && !!flashed && flashed.key === '1' && flashed.home === 'plugin:size-probe/legacy' && flashed.space === 'home', JSON.stringify({ away, flashed }))
  } catch (e) {
    check('跑完没有抛错', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' / ') : String(e))
    await captureWindow(app, path.join(OUT, 'z-error.png')).catch(() => {})
  } finally {
    await app.close().catch(() => {})
    ctx.app = null
    await ctx.close()
  }
  console.log(`截图:${OUT}`)
  process.exit(R.summary() ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
