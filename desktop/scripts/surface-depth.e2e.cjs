// Isolated Electron integration, actual composer, example plugin and developer settings.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { launch, boot, sleep } = require('./lib/uiux-electron.cjs')
process.env.TANGU_HARNESS_QUIET = '1'
const out = process.env.DEPTH_SHOTS
const messages = Array.from({ length: 22 }, (_, i) => ({
  id: 'reading-' + i, role: i % 2 ? 'model' : 'user',
  content: i % 2 ? '先复核自由粒子的推导，再逐步加入势能项。周三做数值计算和误差分析，周五组会讲最关键的一组对照。' : '帮我整理一下第 ' + (i / 2 + 1) + ' 周的研究计划。',
  timestamp: Date.now() - 600000 + i * 2000,
}))
async function run() {
  const ctx = await launch({ tag: 'surface-depth', messages, overrideHome: true, beforeLaunch({ home }) {
    fs.cpSync(path.join(__dirname, 'fixtures/r8dx-sample-v2'), path.join(home, 'plugins/r8dx-sample'), { recursive: true })
  } })
  const { app, win } = ctx
  let current = win
  async function shot(name) {
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    const data = await app.evaluate(async ({ BrowserWindow }, isGallery) => {
      const window = BrowserWindow.getAllWindows().find(w => isGallery ? w.webContents.getURL().includes('window=floating') : !/window=/.test(w.webContents.getURL()))
      return (await window.capturePage()).toPNG().toString('base64')
    }, current !== win)
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64'))
  }
  const theme = async (id) => {
    await win.evaluate(id => {
      const root = document.documentElement
      root.dataset.mode = id === 'dark' ? 'dark' : 'light'
      root.classList.toggle('dark', id === 'dark')
      root.dataset.skin = root.dataset.bg = id === 'sage' ? id : 'cream'
    }, id)
    await sleep(400)
  }
  try {
    await boot(app, win, { space: 'tangu', width: 1512, height: 950 })
    win.setDefaultTimeout(8000)
    await win.evaluate(() => {
      localStorage.setItem('forsion_ui_zoom', '1.1')
      localStorage.setItem('tangu_locale', 'zh')
      localStorage.setItem('forsion_tangu_dev_mode', '1')
    })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await sleep(1800)
    await win.getByRole('button', { name: '稍后', exact: true }).first().click({ timeout: 1200 }).catch(() => {})
    await win.emulateMedia({ reducedMotion: 'no-preference' })
    const ring = win.locator('.t2c-ctxring-btn').first()
    await ring.click()
    await win.waitForSelector('.t2c-ctxring-above')
    for (const id of ['light', 'dark', 'sage']) {
      await theme(id)
      const rect = await win.evaluate(() => {
        const panel = document.querySelector('.t2c-ctxring-above')
        const p = panel.getBoundingClientRect()
        const c = panel.closest('.t2c-card').getBoundingClientRect()
        const stream = document.querySelector('.t2-stream')
        const tail = [...stream.querySelectorAll('.t2-asst')].at(-1)
        return { gap: c.top - p.bottom, right: c.right - p.right, top: p.top, tail: tail.getBoundingClientRect().bottom,
          distance: stream.scrollHeight - stream.scrollTop - stream.clientHeight }
      })
      console.log(id, rect)
      await shot('chat-' + id)
      assert(rect.top >= 0 && Math.abs(rect.gap - 10) < 2 && Math.abs(rect.right) < 2)
      assert(rect.distance < 2 && rect.tail > 0 && rect.tail <= rect.top + 2)
    }
    // Simulate a tall draft in a vertically constrained pane.
    const input = win.locator('.t2c-ctxring-above').first()
    await input.evaluate(el => {
      const card = el.closest('.t2c-card')
      card.style.paddingTop = Math.max(0, card.getBoundingClientRect().top / (card.currentCSSZoom || 1) - 24) + 'px'
    })
    await sleep(450)
    const fits = await input.evaluate(el => {
      const panel = el.getBoundingClientRect()
      const card = el.closest('.t2c-card')
      return { height: panel.height, top: panel.top, cardTop: card.getBoundingClientRect().top, bottom: panel.bottom, trigger: card.querySelector('.t2c-ctxring-btn').getBoundingClientRect().top }
    })
    assert(fits.cardTop < 65 && fits.top >= -1 && fits.height > 48 && fits.bottom < fits.trigger, JSON.stringify(fits))
    await input.locator('.t2c-cu-head').click()
    await sleep(350)
    await input.locator('.t2c-cu-legend').waitFor()
    await input.evaluate(el => el.closest('.t2c-card').style.removeProperty('padding-top'))
    await win.keyboard.press('Escape')
    await win.waitForSelector('.t2c-ctxring-above', { state: 'hidden' })
    await sleep(400)
    const stream = win.locator('.t2-stream').first()
    await stream.hover()
    const bottom = await stream.evaluate(el => el.scrollTop)
    await win.mouse.wheel(0, -700)
    await sleep(500)
    const history = await stream.evaluate(el => el.scrollTop)
    assert(history < bottom - 100)
    await ring.click()
    await sleep(450)
    const after = await win.locator('.t2-stream').first().evaluate(e => e.scrollTop)
    assert(history > 0 && Math.abs(after - history) < 2, 'history shifted ' + history + ' -> ' + after)
    await win.keyboard.press('Escape')
    await sleep(500)
    const summary = win.locator('.t2-tsum > .t2-card:visible').first()
    const head = summary.locator('.t2-card-head')
    const initial = await summary.evaluate(el => el.open)
    await head.click()
    await sleep(250)
    assert.equal(await summary.evaluate(el => el.open), !initial)
    await head.click()
    await sleep(300)
    const box = await head.boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await win.mouse.move(x, y)
    await win.mouse.down()
    await win.mouse.move(x, y + 14, { steps: 4 })
    await sleep(200)
    const lifted = await summary.evaluate(el => [el.classList.contains('t2-card-lifted'), getComputedStyle(el).scale, getComputedStyle(el).boxShadow])
    await win.mouse.up()
    assert(lifted[0] && lifted[2] !== 'none', JSON.stringify(lifted))
    await sleep(300)
    assert(await summary.evaluate(el => !el.classList.contains('t2-card-lifted') && !el.style.transform))
    await win.evaluate(() => localStorage.setItem('forsion_default_space', 'r8dx'))
    await win.reload({ waitUntil: 'domcontentloaded' })
    await win.waitForSelector('[data-r8=main]')
    await win.evaluate(() => window.__r8dx.seed(6))
    await win.waitForSelector('.r8-card .lcl-surface')
    assert.equal(await win.locator('.r8-card [data-elevation=low]').count(), 6)
    await win.locator('[data-r8=more]').click()
    const menu = win.locator('.ctx-menu.plugin-menu').first()
    await menu.waitFor()
    for (const id of ['light', 'dark', 'sage']) {
      await theme(id)
      await shot('plugin-' + id)
      const motion = await menu.evaluate(el => [el.dataset.menuEdge, getComputedStyle(el).animationName, el.style.getPropertyValue('--menu-origin')])
      console.log('menu', motion)
      assert.equal(motion[0], 'below')
      assert.equal(motion[1], 'ui-anchored-in')
      assert.equal(motion[2], 'right top')
    }
    await win.evaluate(() => { document.documentElement.dataset.flat = '1' })
    await sleep(250)
    assert.equal(await menu.evaluate(el => getComputedStyle(el).boxShadow), 'none')
    assert.equal(await win.locator('.r8-card .lcl-surface').first().evaluate(el => getComputedStyle(el).boxShadow), 'none')
    await shot('flat')
    await win.keyboard.press('Escape')
    await sleep(350)
    await win.evaluate(() => { document.documentElement.dataset.motionFade = 'on' })
    await win.locator('[data-r8=more]').click()
    assert(!await menu.evaluate(el => getComputedStyle(el).animationName.includes('anchored')))
    await win.keyboard.press('Escape')
    await sleep(250)
    await win.evaluate(() => { delete document.documentElement.dataset.flat; delete document.documentElement.dataset.motionFade })
    await win.evaluate(() => window.__r8dx.seed(6))
    await win.waitForSelector('.r8-body [data-surface=group] .r8-row')
    assert.equal(await win.locator('.r8-body .lcl-surface').count(), 1)
    assert.equal(await win.locator('.r8-body .r8-row').count(), 12)
    await shot('plugin-group')
    await win.evaluate(() => { window.__r8dx.clear(); window.__r8dx.seed(3) })
    await win.waitForSelector('.r8-card .lcl-surface')
    assert.equal(await win.locator('.r8-card .lcl-surface').count(), 3)
    const event = app.waitForEvent('window', { timeout: 12000 })
    await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'settings', title: '设置', builtin: 'settings', params: { tab: 'developer' } }))
    current = await event
    current.setDefaultTimeout(6500)
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('window=floating'))
      w.setContentSize(1220, 940)
      w.webContents.setZoomFactor(1.1)
    })
    const gallery = current.locator('[data-setting-anchor=component-gallery]')
    await gallery.locator('button[aria-expanded]').click()
    await sleep(450)
    assert(await gallery.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth))
    await shot('gallery')
    const original = await current.evaluate(() => [document.documentElement.dataset.bg, document.documentElement.dataset.mode, localStorage.getItem('forsion_motion_theme')])
    const select = gallery.locator('select').first()
    await gallery.locator('select').nth(1).selectOption('sage')
    await gallery.getByRole('radio', { name: '深色', exact: true }).click()
    for (const id of ['group', 'list', 'segmented', 'select', 'switch', 'stepper', 'meters', 'input', 'empty']) {
      await select.selectOption(id)
      await gallery.locator('[data-part="' + id + '"] > *').first().waitFor()
      const code = await gallery.locator('pre').innerText()
      assert(code.includes('handle.dispose()'))
      new (require('node:vm').Script)(code) // Parse generated examples without executing them.
      if (id === 'group') {
        await gallery.getByRole('radio', { name: '半浮', exact: true }).click()
        await sleep(350)
        await shot('gallery-group')
        assert((await gallery.locator('pre').innerText()).includes('"low"'))
      }
    }
    await gallery.locator('.lcl-gallery-motion summary').click()
    await gallery.locator('[data-motion-card=glide]').click()
    await sleep(350)
    await shot('gallery-motion')
    assert.deepEqual(await current.evaluate(() => [document.documentElement.dataset.bg, document.documentElement.dataset.mode, localStorage.getItem('forsion_motion_theme')]), original)
    console.log('PASS surface depth, plugin menu and gallery')
  } catch (error) {
    await shot('failure').catch(() => {})
    throw error
  } finally { await ctx.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
