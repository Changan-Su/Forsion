/**
 * Dragging a file out of the Files panel to another app: once the mouse button is up, Forsion must not start a system drag.
 *
 * On macOS a webContents.startDrag that comes after the release can leave AppKit waiting for a release that has already
 * happened: the drag image stays on the screen and the app can only be killed. This check counts the startDrag calls in the
 * real app window. It does not reproduce the freeze itself: Playwright's mouse never presses the real button, and a late
 * startDrag came back normally here (NEG=1 on macOS 27).
 *
 *   1 Alt-drag a file row and let go while the drag is being prepared, 10 times → no startDrag, the main process answers
 *   2 the same drag held down → one startDrag with that file and an icon (recorded, not started: the real button is up)
 *   3 the same two for a path that is still on its way (startHostDrag with a promise, as the Forsion Clip card uses it)
 *
 * NEG=1 puts a one-step main process back (wait for the icon, then start): the file row's early releases must reach
 * startDrag, exit code 1. The late path still passes there: the window cancels it before the main process hears of it.
 * Not covered: the real mouse button, and what the receiving app gets.
 *
 * Build first (npm run build), then: npm run e2e:dragout
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const electron = require('./lib/launch-electron.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.join(__dirname, '..')
const NEG = process.env.NEG === '1'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail) => {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  | ' + JSON.stringify(detail)}`)
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'out/main/main.js'))) throw new Error('out/main/main.js is missing: npm run build')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-dragout-'))
  const userData = path.join(home, 'userdata')
  const vault = path.join(home, 'Vault')
  const file = path.join(vault, 'sample.txt')
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(file, 'sample\n')
  for (const dir of [userData, `${userData}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(dir, f), JSON.stringify({ lastVault: vault, localVault: vault }))
  }

  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, '--lang=en-US', ROOT], cwd: ROOT,
    env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: 'http://127.0.0.1:1' },
  })
  const ping = (ms = 3000) => Promise.race([app.evaluate(() => true).catch(() => false), sleep(ms).then(() => false)])
  let win
  try {
    win = await app.firstWindow()
    await win.waitForSelector('#root', { timeout: 30_000 })
    if (!(await skipOnboarding(win))) throw new Error('still in onboarding')
    await win.waitForSelector('.dv-groupview', { timeout: 30_000 })

    await win.locator('.rb-space[aria-label="Tangu"]').first().click({ timeout: 15_000 })
    await sleep(2500)
    const right = win.locator('.dv-edge-right')
    if ((await right.getAttribute('aria-pressed')) !== 'true') await right.click({ timeout: 10_000 })
    await win.locator('.wb-tab--icon:not(.wb-tab--left)[data-view-type="workspace"]').first().click({ timeout: 10_000 })
    const row = win.locator('.t2sf-row.t2sf-file', { hasText: 'sample.txt' }).first()
    for (let i = 0; i < 6 && !(await row.isVisible().catch(() => false)); i++) {
      await win.locator('.t2s-group:has-text("Vault") .t2s-group-toggle').first().click().catch(() => {})
      await sleep(1000)
    }
    await row.waitFor({ timeout: 5000 })

    // A slow icon, so that an early release always lands while the drag is being prepared (the app waits 150 ms at most).
    await app.evaluate(({ app: a, ipcMain, BrowserWindow }, { url, neg }) => {
      const icon = a.getFileIcon.bind(a)
      a.getFileIcon = async (...args) => { await new Promise((r) => setTimeout(r, 100)); return icon(...args) }
      const contents = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url).webContents
      const start = contents.startDrag.bind(contents)
      globalThis.__drags = []
      globalThis.__recordOnly = false
      contents.startDrag = (item) => { globalThis.__drags.push({ file: item.file, icon: !item.icon.isEmpty() }); if (!globalThis.__recordOnly) start(item) }
      if (!neg) return
      ipcMain.removeHandler('pluginFiles:dragPrepare')
      ipcMain.handle('pluginFiles:dragPrepare', async (e, what) => {
        e.sender.startDrag({ file: what.paths[0], icon: await a.getFileIcon(what.paths[0], { size: 'normal' }) })
        return { ready: null, missing: [] }
      })
    }, { url: win.url(), neg: NEG })
    const drags = () => app.evaluate(() => globalThis.__drags.splice(0))
    await win.evaluate(() => { window.__starts = 0; window.addEventListener('dragstart', () => { window.__starts++ }, true) })
    const starts = () => win.evaluate(() => { const n = window.__starts; window.__starts = 0; return n })

    const press = async (target, holdMs) => {
      const box = await target.boundingBox()
      const x = box.x + Math.min(60, box.width / 2), y = box.y + box.height / 2
      await win.keyboard.down('Alt')
      await win.mouse.move(x, y)
      await win.mouse.down()
      await win.mouse.move(x + 6, y + 3)
      await win.mouse.move(x + 14, y + 6)
      await sleep(holdMs)
      await win.mouse.up()
      await win.keyboard.up('Alt')
    }
    const both = async (label, target) => {
      let answered = 0
      for (let i = 0; i < 10; i++) {
        // If the main process hangs, the mouse calls never return.
        await Promise.race([press(target, 0), sleep(3000)])
        await sleep(400)
        if (!(await ping())) break
        answered++
      }
      check(`${label}: let go early 10 times, the app still answers`, answered === 10, { answered })
      if (answered < 10) return false
      const early = { dragstart: await starts(), startDrag: (await drags()).length }
      check(`${label}: every one of them was a drag, none reached the system`, early.dragstart === 10 && early.startDrag === 0, early)
      await app.evaluate(() => { globalThis.__recordOnly = true })
      await press(target, 600)
      const seen = await drags()
      check(`${label}: held down, it starts one drag with the file and an icon`, seen.length === 1 && seen[0].file === file && seen[0].icon, seen)
      await starts()
      await app.evaluate(() => { globalThis.__recordOnly = false })
      return true
    }
    if (!(await both('Files panel row', row))) return
    await win.evaluate((p) => {
      const el = document.createElement('div')
      Object.assign(el, { id: 'late-path', draggable: true, textContent: 'late' })
      el.style.cssText = 'position:fixed;left:40%;top:40%;width:160px;height:60px;z-index:99999;background:#888'
      el.addEventListener('dragstart', (e) => { e.preventDefault(); window.tangu.startHostDrag(new Promise((r) => setTimeout(() => r(p), 120))) })
      document.body.append(el)
    }, file)
    await both('a path still on its way', win.locator('#late-path'))
  } catch (e) {
    const shot = path.join(os.tmpdir(), 'forsion-dragout.png')
    if (await Promise.race([win?.screenshot({ path: shot }).then(() => true, () => false), sleep(5000)])) console.error(`screenshot: ${shot}`)
    throw e
  } finally {
    await Promise.race([app.close().catch(() => {}), sleep(5000)])
    try { app.process().kill('SIGKILL') } catch { /* already gone */ }
    fs.rmSync(home, { recursive: true, force: true })
  }
}

main().then(() => {
  const failed = results.filter((ok) => !ok).length
  console.log(`\n${results.length - failed}/${results.length} passed`)
  process.exit(failed || !results.length ? 1 : 0)
}, (e) => { console.error(e); process.exit(1) })
