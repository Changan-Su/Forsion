/** Windows vault-sidebar regression using real Electron with an isolated profile.
 * Build desktop, then run npm run e2e:vault-sync-dpi under devlock.
 * Device scale is per process. Only the read-only sync status IPC is synthetic.
 */
const assert = require('node:assert/strict')
const path = require('node:path')
const { launch, boot } = require('./lib/uiux-electron.cjs')

async function verify(scale) {
  const ctx = await launch({ tag: 'vault-sync-dpi', windowTimeoutMs: 90_000, args: ['--force-device-scale-factor=' + scale] })
  const { app, win, home } = ctx
  try {
    const now = Date.now()
    const state = {
      config: { backend: 'folder' },
      root: path.join(home, 'vault'), rootError: null, running: false, progress: null,
      lastReport: { ok: true, startedAt: now - 90_000, finishedAt: now - 60_000, errors: [], pendingDeletions: 0 },
    }
    await app.evaluate(({ ipcMain }, status) => {
      ipcMain.removeHandler('remotesync:get')
      ipcMain.handle('remotesync:get', () => status)
    }, state)
    await boot(app, win, { space: 'amadeus', width: 1250, height: 780 })
    assert.ok(Math.abs(await win.evaluate(() => devicePixelRatio) - scale) < 0.01)
    const row = win.locator('.amx-vault-row').filter({ has: win.locator('.vsync-chip') }).first()
    await row.waitFor()
    // Exercise UI zoom separately from native device scale.
    await win.evaluate(() => {
      document.body.style.zoom = '1.1'
      document.documentElement.style.setProperty('--uiz', '1.1')
    })
    assert.ok(Math.abs(await row.evaluate((el) => el.currentCSSZoom) - 1.1) < 0.001)
    const fullChip = row.locator('.vsync-chip:not(.is-compact)')
    const setWidth = (width) => row.evaluate((el, value) => { el.style.width = value + 'px' }, width)
    const measure = () => row.evaluate((el) => {
      const title = el.querySelector('.t2s-special-title')
      const chip = el.querySelector('.vsync-chip')
      const range = document.createRange()
      range.selectNodeContents(title)
      return {
        name: title.textContent.trim(),
        available: title.getBoundingClientRect().width,
        intrinsic: range.getBoundingClientRect().width,
        compact: chip.classList.contains('is-compact'),
        check: !!chip.querySelector('.vsync-mark-check'),
        text: chip.querySelector('.vsync-chip-text')?.textContent ?? '',
        tip: chip.getAttribute('title'),
      }
    })
    await setWidth(500)
    await fullChip.waitFor({ timeout: 4000 })
    const initial = await measure()
    assert.ok(initial.available >= initial.intrinsic)
    assert.match(initial.text, /已同步/)

    let narrow
    for (const width of [180, 170, 160, 150]) {
      await setWidth(width)
      await win.waitForTimeout(150)
      narrow = await measure()
      if (narrow.compact && narrow.available >= narrow.intrinsic) break
    }
    assert.ok(narrow.compact && narrow.available >= narrow.intrinsic, JSON.stringify(narrow))
    assert.equal(narrow.check, true)
    assert.equal(narrow.text, '')
    assert.match(narrow.tip, /已同步.*整个库.*本地文件夹/)

    // The old code counted all of the newly freed flex space as the name's text.
    // It therefore stayed compact after the row grew even with room for both.
    await setWidth(500)
    await fullChip.waitFor({ timeout: 4000 })
    const expanded = await measure()
    assert.equal(expanded.compact, false, JSON.stringify(expanded))
    assert.equal(expanded.name, narrow.name)
    assert.ok(expanded.available >= expanded.intrinsic)
    assert.match(expanded.text, /已同步/)
    assert.equal(expanded.tip, narrow.tip)
    console.log('PASS ' + scale * 100 + '%: narrow and re-expanded vault row', { narrow, expanded })
  } finally { await ctx.close() }
}

;(async () => {
  assert.equal(process.platform, 'win32')
  for (const scale of [1.25, 1.5]) await verify(scale)
})().catch((error) => { console.error(error); process.exitCode = 1 })
