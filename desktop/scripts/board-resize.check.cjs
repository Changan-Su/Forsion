// Real Dockview with parked documents and a standalone board. Count backing-store changes,
// not elapsed milliseconds. At 2x DPR both canvases would otherwise reset on every frame.
const assert = require('node:assert/strict')
const path = require('node:path')
const { chromium } = require('playwright-core')
const base = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'

async function check(browser, paper) {
  const page = await browser.newPage({ viewport: { width: 1690, height: 920 }, deviceScaleFactor: 2 })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(base + '?dock')
  await page.waitForSelector('.dockh-body')
  await page.evaluate(async ({ engine, paper }) => {
    const { registerView, useWorkspace, layoutCoordinator } = await import(engine + '/index.ts')
    const { installBoardShellHarness } = await import('/src/harness/boardShell.tsx')
    const { AmadeusDrawingView } = await import('/src/views/AmadeusDrawingView.tsx')
    const drawingPath = 'Shell.excalidraw.md'
    if (paper) sessionStorage.setItem(drawingPath, [
      '---', 'excalidraw-plugin: parsed', 'forsion-paper: A4', '---', '', '## Drawing', '```json',
      JSON.stringify({ type: 'excalidraw', version: 2, elements: [], appState: {}, files: {} }), '```', '%%',
    ].join('\n'))
    document.body.style.zoom = '1.1'
    __dock.profile('board-resize')
    __dock.open('sidev', {}, true, 'left')
    for (let i = 1; i < 18; i++) __dock.open('mainv', { index: i }, true)
    installBoardShellHarness()
    registerView({ type: 'board-probe', displayName: 'Board', factory: AmadeusDrawingView })
    __dock.open('board-probe', { drawingPath }, true)
    window.layout = layoutCoordinator(useWorkspace.getState().api)
  }, { engine: '/@fs/' + path.resolve(__dirname, '../../lcl/engine').replaceAll('\\', '/'), paper })
  await page.waitForSelector('.amx-drawview canvas.interactive')
  if (paper) await page.waitForSelector('.amx-boardhost[data-paper] .amx-grid')
  const settle = () => page.waitForFunction(() => !layout.busy && !layout.userResizing &&
    !document.querySelector('[data-resizing-board]') && !document.querySelector('[data-layout-phase="transition"]'))
  await settle()
  const cdp = await page.context().newCDPSession(page)
  async function stroke(duringMotion = false) {
    const board = await page.locator('.amx-boardhost').boundingBox()
    const x = board.x + (paper ? board.width / 2 : 350), y = board.y + 340
    if (!duringMotion && !await page.locator('.amx-boardhost[data-draws]').count()) {
      await page.mouse.click(x, y + 70)
      await page.keyboard.press('p')
      await page.waitForSelector('.amx-boardhost[data-draws]')
    }
    const count = await page.evaluate(() => __boardShell.elements().length)
    const pen = (type, dx, buttons) => cdp.send('Input.dispatchMouseEvent', {
      type, x: x + dx, y, pointerType: 'pen', button: type === 'mouseMoved' ? 'none' : 'left', buttons, force: 0.5, clickCount: 1,
    })
    await pen('mousePressed', 0, 1)
    for (const dx of [5, 10, 15, 20]) await pen('mouseMoved', dx, 1)
    await pen('mouseReleased', 20, 0)
    await page.waitForFunction(n => __boardShell.elements().length > n, count, { timeout: 5000 })
    return page.evaluate(() => __boardShell.elements().at(-1))
  }
  const first = await stroke()
  assert.equal(first.type, 'freedraw')
  const result = await page.evaluate(async () => {
    const host = document.querySelector('.amx-boardhost')
    const canvas = window.originalCanvas = host.querySelector('canvas.interactive')
    const toolbar = host.querySelector('.layer-ui__wrapper')
    const frame = () => new Promise(r => requestAnimationFrame(r))
    const stats = { live: 0, static: 0, reserved: 0, error: 0, firstOpen: null }
    const observer = new MutationObserver(records => {
      for (const r of records) stats[r.target === canvas ? 'live' : 'static']++
    })
    for (const layer of host.querySelectorAll('canvas')) observer.observe(layer, { attributes: true, attributeFilter: ['width'] })
    // Trigger inside a frame so the first sample follows the engine's ResizeObserver.
    await frame()
    // The first right toggle must create its group with a board already mounted.
    // Check the synchronous layout too. A frame-only sample misses Dockview's temporary split.
    for (const side of ['right', 'left', 'left', 'right', 'right']) {
      const before = host.clientWidth
      __dock.toggle(side)
      const immediate = host.clientWidth
      do {
        await frame()
        if (host.hasAttribute('data-resizing-board')) stats.reserved++
        const h = host.getBoundingClientRect(), c = canvas.getBoundingClientRect(), u = toolbar.getBoundingClientRect()
        const g = host.hasAttribute('data-paper') && host.querySelector('.amx-grid').getBoundingClientRect()
        stats.error = Math.max(stats.error, Math.abs(u.right - h.right), Math.abs(u.left - h.left), c.left - h.left,
          h.right - c.right, g ? Math.abs(g.left + g.right - h.left - h.right) / 2 : 0)
      } while (layout.busy)
      await frame()
      stats.firstOpen ??= { before, immediate, after: host.clientWidth, live: stats.live, static: stats.static, reserved: stats.reserved }
    }
    observer.disconnect()
    return stats
  })
  console.log(paper ? 'A4' : 'Infinite', result)
  const open = result.firstOpen
  assert.ok(open.before - open.after > 100 && open.after > 800, 'right sidebar must leave room for the sheet')
  assert.ok(Math.abs(open.before - open.immediate) < 2, 'first right sidebar exposed a temporary column width')
  assert.ok(open.reserved > 0 && open.live > 0 && open.live <= 2 && open.static > 0 && open.static <= 2, 'first open resized the canvas per frame')
  assert.ok(result.live <= 10 && result.static <= 10)
  assert.ok(result.error < 2, 'gap, off-center paper or toolbar')
  const toggle = () => page.evaluate(() => __dock.toggle('left'))
  await toggle()
  await page.waitForSelector('[data-resizing-board]')
  await toggle()
  await settle()
  const sash = await page.evaluate(() => {
    const x = document.querySelector('.amx-boardhost').getBoundingClientRect().left
    const box = [...document.querySelectorAll('.dv-sash')].map(s => s.getBoundingClientRect())
      .find(b => b.height > 100 && b.width > 0 && Math.abs(b.left - x) < 25)
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  })
  const before = await page.locator('.amx-boardhost').boundingBox()
  await page.mouse.move(sash.x, sash.y)
  await page.mouse.down()
  await page.mouse.move(sash.x + 90, sash.y, { steps: 10 })
  assert.equal(await page.locator('[data-resizing-board]').count(), 1)
  await page.mouse.up()
  await settle()
  const after = await page.locator('.amx-boardhost').boundingBox()
  assert.ok(before.width - after.width > 50, 'sidebar drag did not move the board')
  await page.waitForFunction(() => originalCanvas === document.querySelector('canvas.interactive') &&
    Math.abs(originalCanvas.width - document.querySelector('.amx-boardhost').getBoundingClientRect().width * devicePixelRatio) < 3)
  const last = await stroke()
  assert.equal(last.type, 'freedraw')
  assert.ok(Math.hypot(first.x - last.x, first.y - last.y) < 2, 'ink origin moved after resize')
  // Capture the point relative to the visible sheet before any application handler runs.
  // A reflow in pointerdown used to displace the first point by half the reserved space.
  await page.evaluate(() => {
    document.querySelector('[data-layout-phase]').style.setProperty('--collapse-duration', '650ms')
    window.addEventListener('pointerdown', event => {
      const host = document.querySelector('.amx-boardhost')
      const box = (host.hasAttribute('data-paper') ? host.querySelector('.amx-grid') : host).getBoundingClientRect()
      window.hit = { x: event.clientX - box.left, y: event.clientY - box.top, moving: host.hasAttribute('data-resizing-board') }
    }, { capture: true, once: true })
    __dock.toggle('right')
  })
  await page.waitForFunction(() => {
    const host = document.querySelector('[data-resizing-board]')
    return host && originalCanvas.clientWidth > host.clientWidth + 30 && host.clientWidth > originalCanvas.clientWidth - 290
  }, null, { timeout: 4000 })
  const moving = await stroke(true)
  const hit = await page.evaluate(() => window.hit)
  console.log('Pen origin error during motion', Math.hypot(hit.x - moving.x, hit.y - moving.y))
  assert.ok(hit.moving && moving.type === 'freedraw' && Math.hypot(hit.x - moving.x, hit.y - moving.y) < 2, 'ink shifted during motion')
  await settle()
  // A genuinely narrow destination must still refit the canvas.
  await page.setViewportSize({ width: 1120, height: 860 })
  await page.waitForFunction(() => document.querySelector('.amx-boardhost').clientWidth < 800 && !layout.busy)
  const narrow = await page.evaluate(async () => {
    const host = document.querySelector('.amx-boardhost')
    const before = host.clientWidth
    let reserved = false
    __dock.toggle('right')
    do {
      await new Promise(r => requestAnimationFrame(r))
      reserved ||= host.hasAttribute('data-resizing-board')
    } while (layout.busy)
    return { before, after: host.clientWidth, reserved }
  })
  console.log('Narrow sidebar', narrow)
  assert.ok(narrow.after < 640 && narrow.after < narrow.before && !narrow.reserved)
  await page.waitForFunction(() => Math.abs(originalCanvas.width / devicePixelRatio - document.querySelector('.amx-boardhost').clientWidth) < 2)
  assert.deepEqual(errors, [])
  await page.close()
}

async function main() {
  const browser = await chromium.launch({ headless: true })
  try {
    await check(browser, false)
    await check(browser, true)
  } finally { await browser.close() }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
