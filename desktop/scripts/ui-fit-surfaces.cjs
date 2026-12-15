const assert = require('node:assert/strict')

module.exports = async function surfaces(page, url, settle, reachable) {
  await page.setViewportSize({ width: 1120, height: 800 })
  await page.goto(url + '?surfaces')
  const pane = page.locator('#pane')
  await pane.waitFor({ timeout: 60000 })
  await page.evaluate(() => {
    document.body.style.zoom = '1.25'
    document.documentElement.style.setProperty('--uiz', '1.25')
  })
  for (const width of [620,320,220]) {
    await pane.evaluate((el, w) => { el.style.width = w + 'px' }, width)
    await settle()
    const geometry = await pane.evaluate(el => {
      const cards = [...el.querySelectorAll('.theme-card')]
      return {
        columns: cards.filter(c => c.offsetTop === cards[0].offsetTop).length,
        overflow: Math.max(...[...el.querySelectorAll('.settings-panel, .settings-control-copy, .settings-inline-actions, .btn')].map(n => n.scrollWidth - n.clientWidth)),
      }
    })
    console.log('pane', width, geometry)
    if (process.env.OUT && width === 320) await pane.screenshot({ path: process.env.OUT + '/pane.png' })
    assert.equal(geometry.columns, width === 620 ? 3 : width === 320 ? 2 : 1)
    assert.ok(geometry.overflow <= 1)
  }
  await pane.locator('[role=radio]').last().click()
  assert.equal(await pane.locator('[role=radio]').last().getAttribute('aria-checked'), 'true')
  const shrink = () => page.evaluate(() => {
    document.body.style.setProperty('--nc-top', '44')
    document.body.style.setProperty('--nc-bottom', '48')
    Object.defineProperties(visualViewport, {
      height: { value: 196, configurable: true }, offsetTop: { value: 28, configurable: true },
      width: { value: 354, configurable: true }, offsetLeft: { value: 40, configurable: true },
    })
    visualViewport.dispatchEvent(new Event('resize'))
  })
  const restore = () => page.evaluate(() => {
    document.body.style.removeProperty('--menu-safe-left')
    document.body.style.removeProperty('--nc-top')
    document.body.style.removeProperty('--nc-bottom')
    for (const k of ['height','width','offsetLeft','offsetTop']) delete visualViewport[k]
    visualViewport.dispatchEvent(new Event('resize'))
  })
  for (const id of ['point','anchor','edge','sheet']) {
    await page.click('#' + id)
    const surface = page.locator(id === 'sheet' ? '.us-sheet' : '.ctx-menu')
    await surface.waitFor()
    await shrink()
    await settle()
    const box = await surface.boundingBox()
    console.log(id, box)
    assert.ok(box.y >= 43 && box.y + box.height <= 225 && box.x >= 39 && box.x + box.width <= 395)
    if (process.env.OUT) await page.screenshot({ path: process.env.OUT + '/' + id + '.png', clip: { x: 40, y: 28, width: 354, height: 196 } })
    if (id === 'anchor') {
      // Constrain width first, then pan into a side inset without a resize.
      await page.evaluate(() => {
        document.body.style.setProperty('--menu-safe-left', '72px')
        Object.defineProperties(visualViewport, { width: { value: 192 }, offsetLeft: { value: 96 } })
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await settle()
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, 'offsetLeft', { value: 16 })
        visualViewport.dispatchEvent(new Event('scroll'))
      })
      await settle()
      const panned = await surface.boundingBox()
      assert.ok(panned.x >= 72 && panned.x + panned.width <= 209, JSON.stringify(panned))
    }
    if (id === 'edge') {
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, 'height', { value: 80 })
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await settle()
      const hiddenAnchor = await surface.boundingBox()
      assert.ok(hiddenAnchor.y >= 44 && hiddenAnchor.y + hiddenAnchor.height <= 109, JSON.stringify(hiddenAnchor))
    }
    await restore()
    await settle()
    assert.ok((await surface.boundingBox()).height > box.height + 30)
    if (id === 'sheet') {
      await page.evaluate(() => {
        document.body.style.setProperty('--nc-bottom', '48')
        const shell = document.createElement('div')
        shell.className = 'mb-shell'
        shell.dataset.nativeChrome = shell.dataset.listFirst = ''
        shell.dataset.nav = 'list'
        document.body.append(shell)
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await settle()
      const padding = () => surface.evaluate(el => parseFloat(getComputedStyle(el.parentElement).paddingBottom))
      assert.ok(await padding() >= 38)
      await page.evaluate(() => {
        document.querySelector('.mb-shell').dataset.nav = 'detail'
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await settle()
      assert.equal(await padding(), 0)
      await page.evaluate(() => document.querySelector('.mb-shell').remove())
    }
    await shrink()
    await settle()
    if (id === 'sheet') {
      const input = surface.locator('input')
      await input.focus()
      await reachable(input)
      assert.ok(await surface.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      await page.keyboard.press('Escape')
      assert.equal(await page.evaluate(() => document.activeElement.id), 'sheet')
    } else {
      const last = surface.locator('button').last()
      await last.scrollIntoViewIfNeeded()
      await reachable(last)
      const r = await last.boundingBox()
      assert.ok(r.y >= 43 && r.y + r.height <= 225, JSON.stringify(r))
      await last.click()
    }
    await surface.waitFor({ state: 'detached' })
    await restore()
  }
  console.log('PASS narrow settings, selection cards, anchored and point menus, mobile sheet')
}
