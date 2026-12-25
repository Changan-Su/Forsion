// npm run build && npm run check:blankdrag. Set BLANK_DRAG_HOLD=1 for an OS drag:
// the console records native window bounds independently of renderer events.
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const root = path.resolve(__dirname, '..')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

async function main() {
  const stub = await startStubEngine()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blank-drag-'))
  const dir = path.join(home, 'userdata')
  let app
  try {
    fs.mkdirSync(dir + '-dev')
    fs.writeFileSync(path.join(dir + '-dev', 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, token: 'blank-drag-test' }))
    app = await electron.launch({ executablePath: process.env.STAGE_ELECTRON, cwd: root, args: [`--user-data-dir=${dir}`, root],
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, PI_CU_SOCKET_PATH: path.join(home, 'no-helper.sock') } })
    const page = await app.firstWindow()
    await page.waitForSelector('.dv-groupview', { state: 'attached', timeout: 60000 })
    await skipOnboarding(page)
    const win = await app.browserWindow(page)
    await win.evaluate(w => { w.unmaximize(); w.setBounds({ x: 60, y: 60, width: 1050, height: 700 }); w.focus() })
    const position = () => win.evaluate(w => w.getPosition())
    const space = async id => {
      await page.locator(`.rb [data-space-id="${id}"]`).first().click()
      await pause(700)
    }
    const point = async selector => {
      await page.locator(selector).first().waitFor({ state: 'visible', timeout: 5000 })
      const xy = await page.evaluate(sel => {
        for (let y = innerHeight - 96; y > 64; y -= 12) {
          for (let x = 90; x < innerWidth - 40; x += 10) {
            const t = document.elementFromPoint(x, y)
            if (t?.matches(sel) && t.getBoundingClientRect().right - x > 20) return { x, y }
          }
        }
      }, selector)
      assert.ok(xy, selector)
      return xy
    }
    async function drag({ x, y }, dx, dy, moves) {
      // CDP dispatches even to an inactive window. The real main process
      // deliberately refuses those moves, so verify native focus first.
      await app.evaluate(({ app }) => app.focus({ steal: true }))
      await win.evaluate(w => w.focus())
      for (let i = 0; i < 15 && !(await win.evaluate(w => w.isFocused())); i++) await pause(50)
      assert.ok(await win.evaluate(w => w.isFocused()), 'window has native focus')
      const before = await position()
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 1 })
      // CDP coordinates are window-relative. Keep the same physical release
      // point after the window followed the pointer.
      if (moves) {
        await pause(120)
        assert.deepEqual(await position(), [before[0] + dx, before[1] + dy])
        await page.mouse.move(x, y)
      }
      await page.mouse.up()
      await pause(170)
      const after = await position()
      console.log({ x, y, before, after })
      assert.deepEqual(after, moves ? [before[0] + dx, before[1] + dy] : before)
    }
    await space('home')
    if (process.env.BLANK_DRAG_HOLD) {
      page.on('console', msg => { if (msg.text().startsWith('pointer:')) console.log(msg.text()) })
      await page.evaluate(() => {
        for (const name of ['pointerdown', 'pointerup']) window.addEventListener(name, e => console.log('pointer:', name, e.screenX, e.screenY, e.target.className), true)
      })
      let last
      for (let i = 0; i < 1200; i++) {
        const pos = String(await position())
        if (last !== pos) console.log('bounds', last = pos)
        if (fs.existsSync(path.join(home, 'done'))) break
        if (!i) console.log('stage', home)
        await pause(150)
      }
      return
    }
    const bg = await point('.hp-root')
    await drag(bg, 3, 1, false)
    await drag(bg, 42, 18, true)
    await page.mouse.click(bg.x, bg.y, { button: 'right' })
    await page.locator('.ctx-menu:visible').first().waitFor({ timeout: 2500 })
    await page.keyboard.press('Escape')
    await space('tangu')
    await drag(await point('.t2s-scroll'), 30, 20, true)
    await drag(await point('.t2-stream, .t2-stream-inner'), -32, -17, true)
    const input = page.locator('.t2c-input-wrap [contenteditable=true], .t2c-input-wrap textarea').first()
    await input.click({ timeout: 4000 })
    await page.keyboard.insertText('Select this text in the composer')
    const box = await input.boundingBox()
    await drag({ x: box.x + 5, y: box.y + 10 }, 102, 0, false)
    assert.ok(await input.evaluate(el => el instanceof HTMLTextAreaElement
      ? el.selectionEnd > el.selectionStart : !!window.getSelection()?.toString()), 'text selected')
    await space('amadeus')
    await drag(await point('.t2s-scroll'), 25, 13, true)
    await drag(await point('.amx-editor:has(> .amx-welcome)'), -25, -13, true)
    const sidebar = page.locator('.t2s-scroll:visible').first()
    const before = await position()
    // Force overflow in the real list without needing a populated user vault.
    await sidebar.evaluate(el => {
      const filler = document.createElement('div')
      filler.style.height = '1800px'
      filler.style.pointerEvents = 'none'
      el.appendChild(filler)
    })
    const list = await sidebar.boundingBox()
    await page.mouse.move(list.x + list.width / 2, list.y + list.height - 65)
    const previousTop = await sidebar.evaluate(el => el.scrollTop)
    await page.mouse.wheel(0, 240)
    await pause(450)
    assert.ok((await sidebar.evaluate(el => el.scrollTop)) > previousTop, 'wheel scrolls the list')
    assert.deepEqual(await position(), before)
    console.log('PASS blank drag')
  } finally {
    await app?.close()
    await stub.close()
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(home + '-workspace', { recursive: true, force: true })
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
