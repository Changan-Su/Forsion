/** Saved sidebar widths must survive normal loads, reset explicitly, and return on undo.
 * npm run check:sidebar-default-width. Real WorkspaceHost in an isolated browser profile. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { build } = require('esbuild')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const root = path.resolve(__dirname, '..')
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sidebar-default-width-'))
const key = 'lcl.sideWidth2.layout-probe'
const remembered = { left: 606, right: 380, bottomH: 260 }
async function main() {
  await build({ entryPoints: [path.join(__dirname, 'fixtures/lcl-layout.tsx')], outfile: path.join(out, 'app.js'), bundle: true,
    platform: 'browser', jsx: 'automatic', nodePaths: [path.join(root, 'node_modules')],
    alias: { '@lcl': path.resolve(root, '../lcl'), '@': path.join(root, 'frontend/src') },
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.svg': 'dataurl' }, logLevel: 'warning' })
  fs.writeFileSync(path.join(out, 'index.html'), `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="app.css"><style>
    *{box-sizing:border-box}html,body,#root{margin:0;width:100%;height:100%}.probe-shell{height:100%;display:flex;background:var(--sidebar-bg)}.probe-ribbon{width:44px;flex:none;padding:14px}main{flex:1;min-width:0;display:flex;flex-direction:column}header,footer{height:32px;flex:none;padding:6px 16px}section{flex:1;min-height:0;position:relative}.probe-content{height:100%;padding:14px;overflow:auto}.probe-content textarea,.probe-content iframe{width:100%}
    </style></head><body><div id="root"></div><script src="app.js"></script></body></html>`)
  const server = http.createServer((req, res) => {
    const file = path.join(out, req.url === '/' ? 'index.html' : req.url.split('?')[0])
    if (req.url === '/blank.html') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>blank</title>'); return }
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return }
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
    res.end(fs.readFileSync(file))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ headless: true, executablePath: findChromium() })
  try {
    const page = await browser.newPage({ viewport: { width: 1862, height: 821 }, deviceScaleFactor: 1.375 })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const settled = () => page.waitForFunction(() => probe.coordinator() && !probe.coordinator().busy && document.querySelector('.wb-workspace-viewport')?.dataset.layoutPhase === 'settled')
    const app = `http://127.0.0.1:${server.address().port}/`
    // Seed storage from a same-origin blank page: on the app page the debounced layout save can land after
    // localStorage.clear(), so the next load silently took the restore path instead of the default build.
    const seed = async (fn, arg) => { await page.goto(`${app}blank.html`); await page.evaluate(fn, arg); await page.goto(app); await settled() }
    const measure = () => page.evaluate(key => ({ widths: { ...probe.ws.getState().sideWidths },
      groups: Object.fromEntries(probe.ws.getState().api.groups.map(g => [g.panels[0]?.params.__loc, g.api.width])),
      saved: JSON.parse(localStorage.getItem(key)), other: localStorage.getItem('lcl.sideWidth2.other-space') }), key)
    // 1. No saved layout: the default builder runs.
    await seed(({ key, remembered }) => {
      localStorage.clear()
      localStorage.setItem(key, JSON.stringify(remembered))
      localStorage.setItem('lcl.sideWidth2.other-space', JSON.stringify({ left: 450 }))
    }, { key, remembered })
    assert.equal(await page.evaluate(() => probe.bootFellThrough()), true, 'first load builds the default layout')
    assert.equal((await measure()).groups.left, 606, 'default build preserves a saved width')
    // 2. Saved layout (the ordinary restart): restore skips the builder, the remembered width still wins over
    // the width serialized in the layout.
    const layoutKey = await page.evaluate(() => probe.layoutKey)
    await page.waitForFunction(layoutKey => localStorage.getItem(layoutKey) !== null, layoutKey)
    await seed(({ key, layoutKey }) => {
      if (localStorage.getItem(layoutKey) === null) throw new Error('layout was not saved')
      localStorage.setItem(key, JSON.stringify({ left: 520 }))
    }, { key, layoutKey })
    assert.equal(await page.evaluate(() => probe.bootFellThrough()), false, 'second load restores the saved layout')
    assert.equal((await measure()).groups.left, 520, 'restored layout uses the remembered width')
    await seed(({ key, remembered }) => localStorage.setItem(key, JSON.stringify(remembered)), { key, remembered })
    assert.equal(await page.evaluate(() => probe.bootFellThrough()), false)
    assert.equal((await measure()).groups.left, 606, 'ordinary load preserves a saved width')
    await page.screenshot({ path: path.join(out, 'before.png'), scale: 'css' })
    const more = page.locator('.dv-edge-more')
    const right = page.locator('.dv-edge-right')
    const before = await right.boundingBox()
    for (let i = 0; i < 2; i++) {
      await right.click()
      await settled()
      assert.deepEqual(await right.boundingBox(), before)
    }
    await more.click()
    assert.equal(await page.locator('.dv-edge-menu button').count(), 2, 'no desktop Mini command in web host')
    await page.setViewportSize({ width: 1650, height: 821 })
    await page.waitForFunction(() => {
      const menu = document.querySelector('.dv-edge-menu:not([inert])')
      return menu && Math.abs(menu.getBoundingClientRect().right - document.querySelector('.dv-edge-more').getBoundingClientRect().right) < 2
    }, null, { timeout: 4000 })
    await page.keyboard.press('End')
    assert.equal(await page.locator(':focus').getAttribute('data-act'), 'edge-bottom')
    await page.keyboard.press('Escape')
    assert.equal(await more.evaluate(el => el === document.activeElement), true)
    await more.click()
    await more.click()
    await page.locator('.dv-edge-menu:not([inert])').waitFor({ state: 'hidden' })
    await more.click()
    await page.locator('.dv-edge-menu:not([inert]) [data-act="edge-reset"]').click()
    await settled()
    const reset = await measure()
    assert.equal(reset.groups.left, 280, 'explicit reset returns the left side to its default')
    assert.equal(reset.groups.right, 300, 'explicit reset returns the right side to its default')
    assert.deepEqual(reset.widths, { left: null, right: null, bottom: null })
    assert.equal(reset.saved, null, 'reset removes the current Space width preference')
    assert.equal(reset.other, JSON.stringify({ left: 450 }), 'other Spaces keep their widths')
    await page.screenshot({ path: path.join(out, 'reset.png'), scale: 'css' })
    assert.equal(await page.evaluate(() => probe.ws.getState().undoResetLayout()), true)
    await settled()
    const undone = await measure()
    assert.equal(undone.groups.left, 606, 'undo restores the original left width')
    assert.equal(undone.groups.right, 380, 'undo restores the original right width')
    assert.deepEqual(undone.saved, remembered, 'undo restores all remembered dimensions')
    await page.evaluate(() => probe.ws.getState().resetLayout({ undoable: true }))
    await settled()
    await page.reload()
    await settled()
    assert.equal((await measure()).groups.left, 280, 'reset survives reload')
    const contentBox = () => page.locator('.wb-view--right:visible').first().boundingBox()
    const prior = await contentBox()
    assert(prior && prior.width > 0)
    // Simulate a Windows caption reservation beside four actual sidebar tabs.
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-tab-titlebar', '')
      document.documentElement.style.setProperty('--windows-caption-width', '138px')
      const ws = probe.ws.getState()
      for (const type of ['document', 'canvas', 'launcher']) ws.openView(type, {}, 'right')
    })
    await settled()
    const tabs = page.locator('.wb-tab--icon:not(.wb-tab--left)')
    await tabs.nth(3).waitFor()
    await page.waitForFunction(() => !!document.querySelector('.dv-edge-extended'), null, { timeout: 4000 })
    const header = page.locator('.dv-edge-extended')
    assert.equal(await header.evaluate(h => h.offsetHeight), 32)
    assert.equal((await measure()).groups.right, 300, 'title extension keeps content width')
    assert.deepEqual(await contentBox(), prior, 'content bounds unchanged')
    // Crowding the adjacent main group must not push the right panel down one row.
    await page.evaluate(() => {
      const ws = probe.ws.getState()
      for (const group of ws.api.groups.filter(g => g.panels[0]?.params.__loc === 'main')) {
        for (let i = 0; i < 10; i++) ws.openView('document', {}, 'main', { newTab: true, groupId: group.id })
      }
    })
    await settled()
    const crowded = page.locator('.dv-tabs-and-actions-container:has(.dv-tabs-overflow-dropdown-root):has(.dv-new-tab)')
    await crowded.last().waitFor({ timeout: 4000 })
    await page.screenshot({ path: path.join(out, 'windows-tabs.png'), scale: 'css' })
    assert.deepEqual(await contentBox(), prior, 'overflow keeps right content aligned')
    assert.equal(await header.evaluate(h => h.offsetHeight), 32)
    for (const control of ['.dv-new-tab', '.dv-tabs-overflow-dropdown-root']) {
      assert(await crowded.last().locator(control).evaluate(el => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      }), control)
    }
    const targets = await tabs.evaluateAll(items => items.map(tab => {
      const { left, right, top, height } = tab.getBoundingClientRect()
      const y = top + height / 2
      const hit = [left + 3, (left + right) / 2, right - 3].every(x => tab.contains(document.elementFromPoint(x, y)))
      return { x: (left + right) / 2, y, hit }
    }))
    assert.equal(targets.length, 4)
    assert(targets.every(t => t.hit), JSON.stringify(targets))
    for (const [i, target] of targets.entries()) {
      await page.mouse.click(target.x, target.y)
      assert(await tabs.nth(i).evaluate(el => el.closest('.dv-tab').classList.contains('dv-active-tab')))
    }
    await page.setViewportSize({ width: 1190, height: 821 })
    await settled()
    const overflow = header.locator('.dv-tabs-overflow-dropdown-root')
    await overflow.waitFor({ timeout: 4000 })
    assert(await header.evaluate(async h => {
      for (let frame = 0; frame < 12; frame++) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        if (h.offsetHeight !== 32 || !h.querySelector('.dv-tabs-overflow-dropdown-root')) return false
      }
      return true
    }), 'compact header stays on one row')
    await overflow.click({ timeout: 4000 })
    const hidden = page.locator('.dv-tabs-overflow-container .dv-tab.dv-inactive-tab').first()
    await hidden.click({ timeout: 4000 })
    assert.equal(await header.evaluate(h => h.offsetHeight), 32)
    assert.equal(await tabs.nth(3).evaluate(el => el.closest('.dv-tab').classList.contains('dv-active-tab')), false)
    assert.deepEqual(errors, [])
    console.log('PASS saved widths, explicit reset, Space isolation, undo and reload')
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)) }
}
main().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => console.log(`Artifacts: ${out}`))
