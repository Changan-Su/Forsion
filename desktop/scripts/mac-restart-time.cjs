// Observe one signed update in a disposable profile. ShipIt owns the relaunch.
// The fixture restores loopback CDP on both launches (see scripts/mac-restart-time.md).
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { chromium } = require('playwright-core')
const { endpoint, mainDocument } = require('./windows-restart-time.cjs')

async function until(sample, label, timeout = 120000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await sample()
    if (result) return result
    await delay(50)
  }
  throw new Error('Timed out waiting for ' + label)
}

function gone(pid) {
  try { process.kill(pid, 0); return false } catch (e) { if (e.code === 'ESRCH') return Date.now(); throw e }
}

async function desktopPid(browser) {
  const session = await browser.newBrowserCDPSession()
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo')
    return processInfo.find(p => p.type === 'browser').id
  } finally { await session.detach() }
}

function readTrace(trace) {
  // Ignore a partial final record if the app is currently appending to this file.
  return fs.readFileSync(trace, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line))
}

function nativeWindowShown(trace, pid, url) {
  const state = readTrace(trace).findLast(e => e.pid === pid && e.event === 'window'
    && e.data.url && mainDocument({ url: () => e.data.url }) === url)
  return state?.data.shown === true
}

async function actionable(page) {
  return page.evaluate(() => document.visibilityState === 'visible' &&
    [...document.querySelectorAll('.rb-space:enabled, .wn-modal button:enabled, .ob3:has(.ob3-update) .ob3-foot button:enabled')].some(button => {
      const r = button.getBoundingClientRect()
      return r.width && r.height && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })).catch(() => false)
}

async function healthy(page) {
  const st = await page.evaluate(() => window.tangu?.backendStatus()).catch(() => null)
  if (st?.state !== 'ready' || !Number.isInteger(st.pid) || st.pid < 1 || !st.url) return null
  const url = new URL('/health', st.url)
  assert.equal(url.origin, 'http://127.0.0.1:' + url.port)
  const health = await fetch(url, { signal: AbortSignal.timeout(800) }).then(r => r.ok && r.json()).catch(() => null)
  return health?.ok === true ? { pid: st.pid, port: url.port, version: health.version } : null
}

function verifyOwner(engine, pid) {
  assert.equal(Number(execFileSync('/bin/ps', ['-o', 'ppid=', '-p', String(engine.pid)])), pid)
  const listeners = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(engine.pid), '-iTCP:' + engine.port, '-sTCP:LISTEN', '-Fp'], { encoding: 'utf8' })
  assert(listeners.split('\n').includes('p' + engine.pid), 'Engine must own its health listener')
}

async function measure(port, version, trace, expectedEngine) {
  const oldEndpoint = await until(() => endpoint(port).catch(() => null), 'original app debugger', 10000)
  const old = await chromium.connectOverCDP(oldEndpoint)
  let next
  try {
    const page = old.contexts()[0].pages().find(p => mainDocument(p))
    assert(page, 'Open the main window of the disposable installation')
    const url = mainDocument(page)
    const oldPid = await desktopPid(old)
    assert(nativeWindowShown(trace, oldPid, url), 'Original main window must be shown and enabled')
    const oldVersion = await page.evaluate(() => window.tangu.appVersion())
    assert.notEqual(oldVersion, version)
    const status = await page.evaluate(() => window.tangu.getUpdaterStatus())
    assert.equal(status.phase, 'downloaded')
    assert.equal(status.version, version)
    const previous = await until(() => healthy(page), 'old managed engine')
    verifyOwner(previous, oldPid)
    const button = page.locator('[data-restart-update]:visible')
    await button.click({ trial: true })
    const prefix = 'forsion:update-click:'
    await button.evaluate((el, prefix) => el.addEventListener('click', e => {
      if (e.isTrusted) console.log(prefix + Math.round(performance.timeOrigin + e.timeStamp))
    }, { capture: true, once: true }), prefix)
    const [message] = await Promise.all([
      page.waitForEvent('console', { predicate: m => m.text().startsWith(prefix), timeout: 10000 }),
      button.click({ noWaitAfter: true }),
    ])
    const clicked = Number(message.text().slice(prefix.length))
    let lastActionable = clicked
    const [engineStopped, oldExit] = await Promise.all([
      until(() => gone(previous.pid), 'old engine exit'),
      until(() => gone(oldPid), 'old desktop exit'),
      until(async () => {
        if (page.isClosed() || gone(oldPid)) return true
        if (nativeWindowShown(trace, oldPid, url) && await actionable(page)) lastActionable = Date.now()
      }, 'old window close'),
    ])
    const ws = await until(() => endpoint(port).catch(() => null), 'ShipIt relaunch')
    next = await chromium.connectOverCDP(ws)
    const pid = await desktopPid(next)
    assert.notEqual(pid, oldPid)
    const main = await until(async () => {
      const p = next.contexts()[0].pages().find(p => mainDocument(p) === url)
      return p && (await p.evaluate(() => window.tangu?.appVersion()).catch(() => null)) === version && p
    }, 'target main document')
    const [uiReady, engine] = await Promise.all([
      until(async () => nativeWindowShown(trace, pid, url) && await actionable(main) && Date.now(), 'actionable workspace'),
      until(async () => {
        const st = await healthy(main)
        return st && { ...st, time: Date.now() }
      }, 'healthy new engine'),
    ])
    assert.notEqual(engine.pid, previous.pid)
    verifyOwner(engine, pid)
    assert.equal(engine.version, expectedEngine, 'Unexpected bundled engine version')
    const events = readTrace(trace)
    const nativeReady = events.find(e => e.pid === oldPid && e.event === 'native-ready' && e.time >= clicked)?.time
    const entry = events.find(e => e.pid === pid && e.event === 'start' && e.time >= clicked)
    const launch = entry?.data?.processStarted
    assert(nativeReady && Number.isFinite(launch) && launch >= clicked && launch <= entry.time, 'Missing native staging or process creation timestamp')
    const ready = Math.max(oldExit, uiReady, engine.time)
    return { oldVersion, version, oldPid, pid, oldEnginePid: previous.pid, enginePid: engine.pid, engineVersion: engine.version,
      clicked, nativeReady, engineStopped, oldExit, launch, mainEntry: entry.time, lastActionable, uiReady, engineReady: engine.time,
      clickToReadyMs: ready - clicked, windowUnavailableMs: uiReady - lastActionable }
  } finally { if (next) await next.close(); await old.close() }
}

if (require.main === module) {
  const [port, version, trace, expectedEngine] = process.argv.slice(2)
  if (!expectedEngine || process.platform !== 'darwin') throw new Error('Usage on macOS: node mac-restart-time.cjs CDP_PORT TARGET_VERSION FIXTURE_TRACE.jsonl ENGINE_VERSION')
  measure(port, version, trace, expectedEngine).then(r => console.log(JSON.stringify(r))).catch(e => { console.error(e); process.exitCode = 1 })
}
