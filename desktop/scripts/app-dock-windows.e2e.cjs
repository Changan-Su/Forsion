/** Real Windows App Dock: isolated Forsion and a separate Electron fixture.
 * npm run e2e:appdock -- --native-helper <windows-bridge.exe> */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const ROOT = path.resolve(__dirname, '..')
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function check(name, pass, detail = undefined) {
  assert.ok(pass, name + (detail ? ' ' + JSON.stringify(detail) : ''))
  console.log('PASS ' + name + (detail ? ' ' + JSON.stringify(detail) : ''))
}
const closeTo = (a, b) => Math.abs(a - b) <= 2
async function until(fn, timeout = 7000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await fn()
    if (value) return value
    await pause(70)
  }
  throw new Error('Timed out: ' + fn)
}

module.exports = async function windowsAppDock(executable) {
  assert.ok(executable, 'Use --native-helper <windows-bridge.exe> on Windows')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-dock-win-'))
  const profile = path.join(home, 'userdata')
  const helper = path.join(home, 'windows-bridge.exe')
  fs.copyFileSync(path.resolve(executable), helper)
  const fixtureCode = path.join(home, 'fixture.cjs')
  const fixtureTitle = 'App Dock exact fixture'
  const quote = 'Selection from the App Dock test'
  fs.writeFileSync(fixtureCode, `
    const { app, BrowserWindow, screen } = require('electron')
    app.whenReady().then(() => {
      const work = screen.getPrimaryDisplay().workArea
      const w = new BrowserWindow({ x: work.x + 60, y: work.y + 70, width: 550, height: 440 });
      w.loadURL('data:text/html,' + encodeURIComponent('<title>${fixtureTitle}</title><textarea aria-label="Fixture note">${quote}</textarea><input type=password value="fixture-secret">'));
    });
  `)
  const stub = await startStubEngine({ sessions: [], messages: [], models: [] })
  fs.mkdirSync(profile + '-dev', { recursive: true })
  fs.writeFileSync(path.join(profile + '-dev', 'tangu-desktop-config.json'), JSON.stringify({
    mode: 'external', backendUrl: stub.url, token: 'dock-check-token',
  }))
  let app, external
  const ask = (cmd, args = {}) => {
    const raw = execFileSync(helper, ['desktop-window-bridge'], {
      input: JSON.stringify({ protocolVersion: 4, id: 'dock-test', cmd, args }) + '\n',
      windowsHide: true, encoding: 'utf8', timeout: 6000,
    })
    const response = JSON.parse(raw)
    assert.equal(response.ok, true, raw)
    return response.result
  }
  try {
    app = await electron.launch({ args: [`--user-data-dir=${profile}`, '--lang=zh-CN', ROOT], cwd: ROOT,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url,
        TANGU_HARNESS_QUIET: '0', PI_COMPUTER_USE_WINDOWS_HELPER_PATH: helper } })
    const main = await app.firstWindow()
    check('Forsion renderer booted', await skipOnboarding(main))
    external = await electron.launch({ args: [`--user-data-dir=${path.join(home, 'target-data')}`, '--force-renderer-accessibility', fixtureCode], cwd: ROOT })
    const fixture = await external.firstWindow()
    await fixture.locator('textarea').waitFor()
    const ownPid = await app.evaluate(() => process.pid)
    const targetPid = await external.evaluate(() => process.pid)
    const target = ask('dockCandidates', { excludePids: [ownPid] }).windows.find((w) => w.pid === targetPid && w.title === fixtureTitle)
    check('native Windows window picker sees the exact external HWND', !!target?.windowId, target)
    const targetId = { pid: target.pid, windowId: target.windowId }
    check('native probe rejects a mismatched owner PID', ask('dockProbe', { ...targetId, pid: ownPid }).exists === false)

    const result = await main.evaluate(() => window.tangu.appDockOpen())
    check('renderer opens App Dock over the production IPC', result.ok, result)
    const dock = await until(() => app.windows().find((page) => page.url().includes('dock=1')))
    await dock.locator(`.dock-picker-row[data-window-id="${target.windowId}"]`).click()
    const panel = await app.browserWindow(dock)
    const panelBounds = () => panel.evaluate((win) => ({ ...win.getBounds(), visible: win.isVisible() }))
    const rect = async () => {
      const r = ask('dockProbe', targetId)
      return app.evaluate(({ screen }, b) => screen.screenToDipRect(null, b),
        { x: r.x, y: r.y, width: r.w, height: r.h })
    }
    const joined = async () => {
      const t = await rect(), d = await panelBounds()
      return d.visible && closeTo(d.x, t.x + t.width) && closeTo(d.y, t.y) && closeTo(d.height, t.height) ? { t, d } : false
    }

    check('panel is docked at the live target frame', !!await until(joined), await joined())
    await dock.locator('[data-ref-kind="app"]').first().waitFor()
    check('the chat composer includes the chosen app reference', await dock.locator('[data-ref-kind="app"]').count() > 0)

    await external.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      const b = w.getBounds()
      w.setBounds({ x: b.x + 75, y: b.y + 35, width: b.width + 30, height: b.height - 20 })
    })
    try { check('target move and resize keep the live dock seam', !!await until(joined), await joined()) }
    catch (error) { console.error(JSON.stringify({ target: await rect(), dock: await panelBounds() })); throw error }

    await pause(120) // Let the programmatic panel placement settle before the reverse gesture.
    const before = await rect()
    await panel.evaluate((w) => {
      const b = w.getBounds()
      w.setBounds({ ...b, x: b.x + 45, y: b.y + 25 })
    })
    const moved = await until(async () => {
      const after = await rect()
      return closeTo(after.x, before.x + 45) && closeTo(after.y, before.y + 25) && closeTo(after.width, before.width) ? after : false
    }).catch(async (error) => {
      console.error(JSON.stringify({ before, target: await rect(), dock: await panelBounds() }))
      throw error
    })
    check('panel move carries the target and preserves its width', !!moved, { before, moved })
    await pause(420)
    const resizedBefore = await rect()
    await panel.evaluate((w) => {
      const b = w.getBounds()
      w.setBounds({ ...b, x: b.x - 25, width: b.width + 25, height: b.height + 16 })
    })
    const resized = await until(async () => {
      const after = await rect()
      return closeTo(after.width, resizedBefore.width - 25) && closeTo(after.height, resizedBefore.height + 16) ? after : false
    }).catch(async (error) => {
      console.error(JSON.stringify({ resizedBefore, target: await rect(), dock: await panelBounds() }))
      throw error
    })
    check('dragging the inner seam resizes both windows', !!resized, { resizedBefore, resized })
    check('joint windows settle back into a single seam', !!await until(joined), await joined())

    await external.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize())
    check('minimizing the external HWND hides the dock', await until(async () => !(await panelBounds()).visible))
    await external.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore())
    check('restoring the external HWND makes the dock follow again', !!await until(joined), await joined())

    await fixture.locator('textarea').evaluate((e) => { e.focus(); e.select() })
    const selection = await dock.evaluate(() => window.tangu.appDockSelection())
    check('UIA returns the exact selected text to the production dock IPC', selection.text === quote, selection)

    await fixture.locator('input[type=password]').evaluate((e) => { e.focus(); e.select() })
    const hidden = await dock.evaluate(() => window.tangu.appDockSelection())
    check('UIA selection excludes the synthetic password', !JSON.stringify(hidden).includes('fixture-secret'))

    await dock.screenshot({ path: path.join(home, 'docked-chat.png'), timeout: 3500 })
    const closed = dock.waitForEvent('close', { timeout: 7000 })
    await external.close()
    external = null
    await closed
    check('closing the external HWND closes the dock', dock.isClosed())
    console.log('SCREENSHOT ' + path.join(home, 'docked-chat.png'))
  } catch (error) {
    console.error(error)
    throw error
  } finally {
    if (external) await external.close().catch(() => {})
    if (app) await app.close().catch(() => {})
    stub.close()
  }
}
