/**
 * Ribbon 置顶 + 两区按高度扩展× 真 Electron(桩引擎):真窗口走一轮并截图,给人看观感。
 *   - 全新档案:四个默认 Space 依次置顶、置顶组和其余之间一条线;
 *   - 110% 缩放下 820 / 1300 高各一张(亮 / 暗、展开 / 只显示图标);
 *   - 右键非置顶的 Space → 菜单有「置顶」,点了进置顶组末尾;再右键它 → 「取消置顶」,点了回到线下第一格;
 *   - 主位槽右键不出现置顶项。
 * 需先在本检出 `npx electron-vite build`(量的是 out/)。
 * 用法:node scripts/ribbon-pin.shot.cjs   旋钮:SHOT_DIR=<目录>
 */
const path = require('path')
const { sleep, shotDir, makeReporter, launch, boot, captureWindow } = require('./lib/uiux-electron.cjs')

const snap = (win) => win.evaluate(() => {
  const top = document.querySelector('.rb-group.rb-top')
  const pins = [...(top?.querySelectorAll('.rb-slot[data-rb-pin]') ?? [])].map((el) => el.dataset.id)
  const shown = [...(top?.querySelectorAll('.rb-slot') ?? [])].map((el) => el.dataset.id)
  const bot = [...document.querySelectorAll('.rb-group.rb-bottom .rb-slot')].map((el) => el.dataset.id)
  const sep = top?.querySelector('.rb-sep')
  const sr = sep?.getBoundingClientRect()
  return {
    pins, shown, bot, sep: sr ? { w: Math.round(sr.width), h: Math.round(sr.height), bg: getComputedStyle(sep).backgroundColor, op: getComputedStyle(sep).opacity } : null,
    more: { top: !!document.querySelector('[data-rb-more="top"]'), bottom: !!document.querySelector('[data-rb-more="bottom"]') },
    stored: JSON.stringify(JSON.parse(localStorage.getItem('forsion_tangu_ribbon_v3')).pinnedTop),
    order: JSON.parse(localStorage.getItem('forsion_tangu_ribbon_v3')).order,
    inner: window.innerHeight, zoom: window.devicePixelRatio,
  }
})
const menuRows = (win) => win.evaluate(() => {
  const m = document.querySelector('.rb-menu:not([data-lcl-exit])') ?? document.querySelector('[role="menu"]')
  return m ? [...m.querySelectorAll('button, [role="menuitem"]')].map((b) => (b.textContent || '').trim()) : null
})
const center = (win, sel) => win.evaluate((s) => {
  const el = document.querySelector(s)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}, sel)

;(async () => {
  const r = makeReporter()
  const dir = shotDir('ribbon-pin')
  const { app, win, close } = await launch({ tag: 'ribbon-pin' })
  const size = (w, h) => app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.w, s.h), { w, h })
  const zoom = (f) => app.evaluate(({ BrowserWindow }, f) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(f), f)
  const settle = async () => {
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })
    await win.waitForSelector('#tangu-splash', { state: 'detached', timeout: 20_000 }).catch(() => {})
    await sleep(1500)
  }
  try {
    await boot(app, win, { space: 'tangu', width: 1280, height: 820 })
    await settle()
    const s0 = await snap(win)
    const expected = ['space:tangu', 'space:amadeus', 'space:calendar', 'space:luoshu']
    r.check('播种:全新档案按顺序写入四项置顶', JSON.stringify(JSON.parse(s0.stored)) === JSON.stringify(expected), s0.stored)
    r.check('播种:四项默认 Space 均已按顺序显示', JSON.stringify(s0.pins) === JSON.stringify(expected), JSON.stringify({ pins: s0.pins, stored: s0.stored }))
    r.check('播种:没有自定义排序,沿用默认顺序', JSON.stringify(s0.order) === '[]', JSON.stringify(s0.order))
    r.check('分隔线 1px', !!s0.sep && s0.sep.h === 1, JSON.stringify(s0.sep))

    r.check('删除恢复只认本机用户目录,拒绝非法名称', await win.evaluate(async () => {
      const slug = 'ribbon-test-' + crypto.randomUUID()
      const api = window.tangu
      if (await api.spacesUserExists(slug)) return false
      await api.spacesSave(slug, '{}')
      try {
        if (!await api.spacesUserExists(slug)) return false
        try { await api.spacesUserExists('../invalid'); return false } catch { /* expected */ }
      } finally { await api.spacesDelete(slug) }
      return !(await api.spacesUserExists(slug))
    }))

    // 模拟已运行过旧迁移的档案:用户改过排序,旧版只置顶两项,日历收进收纳夹。
    await win.evaluate(() => {
      localStorage.removeItem('forsion_tangu_ribbon_v3')
      localStorage.setItem('forsion_tangu_ribbon_order', JSON.stringify(['space:tangu', 'space:amadeus', 'space:inbox', 'space:luoshu']))
      localStorage.setItem('forsion_tangu_ribbon_pinned_top', JSON.stringify(['space:tangu', 'space:amadeus']))
      localStorage.setItem('forsion_tangu_ribbon_v2', JSON.stringify({ bottomOrder: [], commandItems: [], commandIcons: {}, folders: [{ id: 'folder:fixture', name: 'Fixture', zone: 'top', items: ['space:calendar'] }] }))
    })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await settle()
    const upgraded = await snap(win)
    r.check('升级档案:旧版仅置顶两个时补齐四个,按规定顺序', JSON.stringify(JSON.parse(upgraded.stored)) === JSON.stringify(expected), upgraded.stored)
    r.check('升级档案:快照保留旧普通排序', JSON.stringify(upgraded.order) === JSON.stringify(['space:tangu', 'space:amadeus', 'space:inbox', 'space:luoshu']), JSON.stringify(upgraded.order))
    r.check('升级档案:四项默认 Space 均已按新顺序显示', JSON.stringify(upgraded.pins) === JSON.stringify(expected), JSON.stringify(upgraded))
    r.check('升级档案:日历移出收纳夹且迁移标记已落盘', await win.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('forsion_tangu_ribbon_v3'))
      return saved.folders[0].items.length === 0 && saved.seeded === true
    }))
    const calendar = await center(win, '.rb-top .rb-slot[data-id="space:calendar"]')
    await win.mouse.click(calendar.x, calendar.y, { button: 'right' })
    await win.getByRole('menuitem', { name: '取消置顶' }).first().click()
    await win.waitForFunction(() => {
      const saved = JSON.parse(localStorage.getItem('forsion_tangu_ribbon_v3'))
      return !saved.pinnedTop.includes('space:calendar') && saved.order.includes('space:calendar') &&
        !document.querySelector('.rb-slot[data-id="space:calendar"][data-rb-pin]')
    }, null, { timeout: 3000 })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await settle()
    const reloaded = await snap(win)
    r.check('取消日历置顶并重载后旧夹关系不复活', !reloaded.pins.includes('space:calendar') && reloaded.shown[3] === 'space:calendar', JSON.stringify(reloaded))
    // 截图和右键测试用全新顺序,保留已完成迁移的置顶组。
    await win.evaluate((expected) => {
      localStorage.removeItem('forsion_tangu_ribbon_order')
      const saved = JSON.parse(localStorage.getItem('forsion_tangu_ribbon_v3'))
      localStorage.setItem('forsion_tangu_ribbon_v3', JSON.stringify({ ...saved, order: [], folders: [], pinnedTop: expected }))
    }, expected)
    await win.reload({ waitUntil: 'domcontentloaded' })
    await settle()

    for (const mode of ['light', 'dark']) {
      await win.evaluate((m) => { localStorage.setItem('forsion_theme_pref', m); localStorage.setItem('forsion_tangu_ribbon_expanded', '1') }, mode)
      await win.reload({ waitUntil: 'domcontentloaded' })
      await settle()
      await zoom(1.1)
      for (const h of [820, 1300]) {
        await size(1280, Math.round(h * 1.1))
        await sleep(900)
        const s = await snap(win)
        r.note(`${mode} ${h}: 上区露 ${s.shown.length}(置顶 ${s.pins.length})/ 命令区露 ${s.bot.length} · +N 上 ${s.more.top} 下 ${s.more.bottom} · 线 ${JSON.stringify(s.sep)} · innerHeight ${s.inner}`)
        r.check(`${mode} ${h}: 上区 ≤ 9、命令区 ≤ 7`, s.shown.length <= 9 && s.bot.length <= 7, JSON.stringify(s))
        r.note(`${mode} ${h} 展开`, await captureWindow(app, path.join(dir, `${mode}-${h}-expanded.png`)))
      }
      await win.evaluate(() => localStorage.setItem('forsion_tangu_ribbon_expanded', '0'))
      await win.reload({ waitUntil: 'domcontentloaded' })
      await settle()
      const s = await snap(win)
      r.check(`${mode} 只显示图标: 线 16px 宽`, !!s.sep && s.sep.w === 16, JSON.stringify(s.sep))
      r.note(`${mode} 1300 只显示图标`, await captureWindow(app, path.join(dir, `${mode}-1300-collapsed.png`)))
    }

    // 右键置顶 / 取消置顶(亮色、展开、1300 高)
    await win.evaluate(() => { localStorage.setItem('forsion_theme_pref', 'light'); localStorage.setItem('forsion_tangu_ribbon_expanded', '1') })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await settle()
    await zoom(1.1)
    await size(1280, 1430)
    await sleep(900)
    const before = await snap(win)
    const target = before.shown.find((id) => !before.pins.includes(id) && id.startsWith('space:'))
    r.check('有可置顶的非置顶 Space', !!target, JSON.stringify(before.shown))
    if (target) {
      const p = await center(win, `.rb-top .rb-slot[data-id="${target}"]`)
      await win.mouse.click(p.x, p.y, { button: 'right' })
      await sleep(350)
      const rows = await menuRows(win)
      r.check('右键非置顶 Space:菜单有「置顶」', !!rows && rows.includes('置顶') && !rows.includes('取消置顶'), JSON.stringify(rows))
      r.note('右键菜单', await captureWindow(app, path.join(dir, 'light-1300-menu-pin.png')))
      await win.getByRole('menuitem', { name: '置顶' }).first().click().catch(async () => { await win.locator('.rb-menu button', { hasText: /^置顶$/ }).first().click() })
      await sleep(600)
      const after = await snap(win)
      r.check('置顶后排到置顶组末尾', after.pins.at(-1) === target, JSON.stringify(after.pins))
      r.note('置顶后', await captureWindow(app, path.join(dir, 'light-1300-pinned.png')))
      const p2 = await center(win, `.rb-top .rb-slot[data-id="${target}"]`)
      await win.mouse.click(p2.x, p2.y, { button: 'right' })
      await sleep(350)
      const rows2 = await menuRows(win)
      r.check('右键置顶的:菜单有「取消置顶」', !!rows2 && rows2.includes('取消置顶'), JSON.stringify(rows2))
      await win.getByRole('menuitem', { name: '取消置顶' }).first().click().catch(async () => { await win.locator('.rb-menu button', { hasText: /^取消置顶$/ }).first().click() })
      await sleep(600)
      const back = await snap(win)
      r.check('取消置顶后回到线下第一格', !back.pins.includes(target) && back.shown[back.pins.length] === target, JSON.stringify(back.shown))
    }
    // 主位槽右键:不出现置顶项
    const hp = await center(win, '.rb-home .rb-slot, .rb-home .rb-btn')
    if (hp) {
      await win.mouse.click(hp.x, hp.y, { button: 'right' })
      await sleep(350)
      const rows = await menuRows(win)
      r.check('主位槽右键不出现置顶项', !rows || (!rows.includes('置顶') && !rows.includes('取消置顶')), JSON.stringify(rows))
      await win.keyboard.press('Escape')
    } else r.note('没有主位槽,跳过')
  } catch (e) {
    r.check('脚本跑完', false, e.stack)
  } finally {
    await close()
    process.exitCode = r.summary() ? 1 : 0
  }
})()
