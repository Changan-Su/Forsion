const assert = require('node:assert/strict')
const path = require('node:path')

module.exports = async function dialogs(page, settle, bounds, height) {
  const active = page.locator('dialog[open]:not([data-lcl-exit])')
  const result = () => page.textContent('output')
  const shot = async name => {
    if (height === 320 && process.env.OUT) await page.screenshot({ path: path.join(process.env.OUT, name + '.png') })
  }
  for (const id of ['confirm', 'assets', 'folder', 'drawing']) {
    await page.click('#' + id)
    await active.waitFor()
    await settle()
    await bounds(0, height)
    assert.ok(await active.evaluate(el => el.contains(document.activeElement) && !document.activeElement.matches('[data-danger]')))
    if (id === 'confirm') {
      await page.keyboard.press('Enter')
      assert.equal(await active.count(), 1)
      await active.locator('[data-danger]').click()
      assert.equal(await result(), 'confirmed')
    } else if (id === 'assets') {
      await shot(id)
      await active.locator('.dialog-actions button').nth(1).click()
      assert.equal(await result(), 'only')
    } else if (id === 'folder') {
      await active.locator('.dialog-listitem').last().click()
      assert.equal(await result(), '9')
    } else {
      const input = active.locator('input')
      assert.ok(await input.evaluate(el => el === document.activeElement))
      await input.fill('Board')
      await input.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })))
      await active.locator('.amx-kindpick-one').nth(1).click()
      await active.locator('.amx-bs-chip').nth(1).click()
      await settle()
      await bounds(0, height)
      await active.locator('[data-primary]').click()
      assert.equal(await result(), 'Board')
    }
    assert.equal(await page.evaluate(() => document.activeElement.id), id)
  }
  for (const id of ['home', 'library']) {
    await page.click('#' + id + '-fit')
    if (id === 'library') await page.locator('.wl-browse').click()
    await active.waitFor()
    await settle()
    if (id === 'library') await active.locator('[data-widget="fit-7"]').click()
    else assert.match(await active.locator('footer button').first().innerText(), /^(Cancel|取消)$/)
    await settle()
    const fits = await active.evaluate(el => {
      const r = el.getBoundingClientRect()
      const panels = [el, ...el.querySelectorAll('.wl-window,.wl-body,.wl-tiles,.wl-config,.home-body')]
      return [r.left, r.top, r.right, r.bottom, ...panels.map(panel => panel.scrollWidth - panel.clientWidth)]
    })
    const [left, top, right, bottom, ...overflow] = fits
    assert.ok(left >= -1 && top >= -1 && right <= page.viewportSize().width + 1 && bottom <= height + 1 &&
      Math.max(...overflow) <= 1, id + JSON.stringify(fits))
    await active.locator(id === 'home' ? '.home-primary' : '.wl-confirm').scrollIntoViewIfNeeded()
    await shot(id)
    await active.locator(id === 'home' ? '.home-primary' : '.wl-confirm').click()
    assert.equal(await result(), id === 'home' ? 'home' : 'item-7')
  }
  await page.click('#plugin')
  const plugin = page.locator('dialog.plugin-dialog[open]')
  await plugin.waitFor()
  await page.evaluate(() => {
    Object.defineProperties(visualViewport, { height: { value: 186, configurable: true }, offsetTop: { value: 22, configurable: true } })
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await settle()
  const metrics = await plugin.evaluate(el => {
    const r = el.getBoundingClientRect()
    return [r.left, r.right, r.top, r.bottom, el.scrollWidth - el.clientWidth]
  })
  assert.ok(metrics[0] >= 0 && metrics[1] <= page.viewportSize().width + 1 && metrics[2] >= 21 && metrics[3] <= 209 && metrics[4] <= 1, JSON.stringify(metrics))
  await shot('plugin')
  await plugin.locator('button').last().click()
  assert.equal(await result(), 'plugin-closed')
  await page.evaluate(() => {
    delete visualViewport.height
    delete visualViewport.offsetTop
    visualViewport.dispatchEvent(new Event('resize'))
  })
  for (const id of ['remote', 'mcp']) {
    await page.click('#' + id)
    const box = page.locator('[data-viewport-layer]:not([data-lcl-exit]) > [role=dialog]')
    await box.waitFor()
    if (id === 'remote') await box.locator('[data-git-add-remote="github"]').click()
    else {
      await box.locator('.mcp-import-actions button').last().click()
      await box.locator('[role=alert]').waitFor()
    }
    await settle()
    await shot(id)
    const rect = await box.evaluate(el => {
      const r = el.getBoundingClientRect()
      return [r.left, r.right, r.top, r.bottom, el.scrollWidth - el.clientWidth]
    })
    const [l,r,t,b,x] = rect
    assert.ok(l >= -1 && r <= page.viewportSize().width + 1 && t >= -1 && b <= height + 1 && x <= 1, id + JSON.stringify(rect))
    await box.locator(id === 'remote' ? '.dialog-actions button' : '.mcp-import-actions button').first().click()
    await box.waitFor({ state: 'detached' })
  }
  console.log('PASS confirmation, attachment, folder, drawing, remote and import', height)
}
