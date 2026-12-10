// Run against a disposable Windows installation with a downloaded update. The
// installer must relaunch the client itself. Expose loopback CDP on the new
// process through the fixture launcher. No timing code runs in the product.
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { chromium } = require('playwright-core')

async function endpoint(port) {
  assert(/^\d+$/.test(port) && Number(port) > 0 && Number(port) <= 65535, 'Expected a loopback CDP port')
  const response = await fetch('http://127.0.0.1:' + port + '/json/version', { signal: AbortSignal.timeout(500) })
  if (!response.ok) throw new Error('CDP is unavailable')
  return (await response.json()).webSocketDebuggerUrl
}

function mainDocument(page) {
  const url = new URL(page.url())
  if (url.protocol !== 'file:' || url.searchParams.has('window') || !url.pathname.endsWith('/renderer/index.html')) return null
  url.hash = ''
  return url.href
}

async function waitForReady(pages, mainUrl, version, selector) {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    for (const page of pages()) {
      if (mainDocument(page) !== mainUrl) continue
      const status = await page.evaluate(async ({ version, selector }) => {
        if (document.visibilityState !== 'visible' || await window.tangu?.appVersion?.() !== version) return null
        const actionable = [...document.querySelectorAll(selector)].some(button => {
          const r = button.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        })
        return actionable ? window.tangu.backendStatus() : null
      }, { version, selector }).catch(() => null) // A target may be navigating to the application.
      if (status?.state !== 'ready' || !status.url || !Number.isInteger(status.pid) || status.pid <= 0) continue
      assert.equal(new URL(status.url).hostname, '127.0.0.1')
      const health = await fetch(new URL('/health', status.url), { signal: AbortSignal.timeout(2000) })
        .then(response => response.ok ? response.json() : null).catch(() => null)
      if (health?.ok === true) return { pid: status.pid, engineVersion: health.version }
    }
    await delay(50)
  }
  throw new Error('Timed out waiting for the visible ' + version + ' window, actionable control and healthy local engine')
}

// A workspace action or the release dialog's own control confirms the UI is
// usable. Window chrome alone can be present before the workspace mounts.
const defaultControl = '.rb-btn:enabled, .wn-modal button:enabled, .ob3-foot button:enabled'

async function measure({ page, oldExit, newPort, version, selector = defaultControl }) {
  const button = page.locator('[data-restart-update]:visible')
  const oldVersion = await page.evaluate(() => window.tangu.appVersion())
  assert.notEqual(oldVersion, version, 'Already at the requested version')
  const mainUrl = mainDocument(page)
  assert(mainUrl, 'Expected the main application window')
  const old = await waitForReady(() => [page], mainUrl, oldVersion, selector)
  await button.waitFor({ timeout: 60000 })
  await button.click({ trial: true })
  // Time the trusted renderer event, excluding automation setup and button discovery.
  const prefix = 'forsion-restart-click:'
  await button.evaluate((element, prefix) => element.addEventListener('click', event => {
    if (event.isTrusted) console.log(prefix + Math.round(performance.timeOrigin + event.timeStamp))
  }, { capture: true, once: true }), prefix)
  const [clicked] = await Promise.all([
    page.waitForEvent('console', { predicate: m => m.text().startsWith(prefix), timeout: 15000 }),
    button.click({ noWaitAfter: true }),
  ])
  const start = Number(clicked.text().slice(prefix.length))
  const exited = await oldExit
  assert(exited >= start, 'Old process exited before the click')
  let ws
  while (!ws && Date.now() - start < 240000) {
    try { ws = await endpoint(newPort) } catch { await delay(50) }
  }
  assert(ws, 'Installer did not relaunch an inspectable application')
  const browser = await chromium.connectOverCDP(ws)
  try {
    const context = browser.contexts()[0]
    const engine = await waitForReady(() => context.pages(), mainUrl, version, selector)
    assert.notEqual(engine.pid, old.pid, 'Old engine answered after the restart')
    return { oldVersion, version, engineVersion: engine.engineVersion, clickToOldExitMs: exited - start,
      clickToReadyMs: Date.now() - start, clickedAt: start }
  } finally { await browser.close() }
}

module.exports = { measure, endpoint, mainDocument }
if (require.main === module) {
  ;(async () => {
    const [oldPort, newPort, version, selector] = process.argv.slice(2)
    if (!version) throw new Error('Usage: node windows-restart-time.cjs OLD_CDP_PORT NEW_CDP_PORT TARGET_VERSION [ACTIONABLE_SELECTOR]')
    const old = await chromium.connectOverCDP(await endpoint(oldPort))
    const cancel = new AbortController()
    try {
      const session = await old.newBrowserCDPSession()
      const { processInfo } = await session.send('SystemInfo.getProcessInfo')
      const pid = processInfo.find(p => p.type === 'browser').id
      const page = old.contexts()[0].pages().find(mainDocument)
      assert(page, 'Open the main window of the isolated old installation')
      const oldExit = (async () => {
        const deadline = Date.now() + 300000
        while (Date.now() < deadline) {
          if (cancel.signal.aborted) return
          try { process.kill(pid, 0) } catch (e) { if (e.code === 'ESRCH') return Date.now(); throw e }
          await delay(50)
        }
        throw new Error('Old application did not exit')
      })()
      console.log(JSON.stringify(await measure({ page, oldExit, newPort, version, selector }), null, 2))
    } finally { cancel.abort(); await old.close() }
  })().catch(error => { console.error(error); process.exitCode = 1 })
}
