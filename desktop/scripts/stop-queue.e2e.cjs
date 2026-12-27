/** Real Electron: Stop when the engine does not confirm, and what happens to queued items.
 * npm run build && npm run e2e:stopqueue   (stub engine, no account or model used)
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const ROOT = path.resolve(__dirname, '..')
const check = (name, ok, detail) => { assert.ok(ok, `${name}${detail ? ` | ${detail}` : ''}`); console.log(`PASS ${name}`) }
async function until(fn, ms = 8000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 100)) } }

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-stop-')), userdata = path.join(home, 'userdata'), vault = path.join(home, 'vault')
  const now = Date.now(), aborts = [], retries = []
  let confirms = false
  fs.mkdirSync(vault)
  const stub = await startStubEngine({
    sessions: [{ id: 'sess-main', title: 'Stop check', model_id: 'm1', created_at: now, updated_at: now, projectless: true }],
    messages: [{ id: 'u1', role: 'user', content: 'First question', timestamp: now - 500 }, { id: 'a1', role: 'model', content: 'First answer.', timestamp: now - 400 }],
    override: async ({ path: route, method }) => {
      if (route === '/api/brain/users/me') return { id: 'test-stop', username: 'Stop tester' }
      // A turn that is not confirmed as stopped is still listed as running.
      if (route === '/agent/runs' && method === 'GET') return { runs: stub.seen.runs.length === 1 && !confirms ? [{ id: 'r1', status: 'running', session_id: 'sess-main', assistant_message_id: 'a-r1' }] : [] }
      const abort = /^\/agent\/runs\/([^/]+)\/abort$/.exec(route)
      if (abort && method === 'POST') { aborts.push(abort[1]); if (!confirms) return { success: true, settled: false, status: 'running' } }
      if (/compact/.test(route) && method === 'POST') retries.push(route)
    },
  })
  const token = ['test', Buffer.from(JSON.stringify({ sub: 'test-stop', exp: Math.floor(now / 1000) + 864000 })).toString('base64url'), 'test'].join('.')
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl: stub.url, token }))
  for (const dir of [userdata, `${userdata}-dev`]) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    fs.writeFileSync(path.join(dir, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stub.url, cloudUrl: stub.url, token }))
  }
  let app, win
  try {
    app = await electron.launch({ args: [`--user-data-dir=${userdata}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    win = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 900))
    await win.waitForSelector('#root')
    await win.evaluate(() => { localStorage.setItem('forsion_default_space', 'tangu'); localStorage.setItem('tangu_locale', 'zh') })
    await win.reload({ waitUntil: 'domcontentloaded' })
    check('main window is past onboarding', await skipOnboarding(win))
    await win.addStyleTag({ content: '.sync-setup-backdrop { display: none !important; }' })
    const input = win.locator('.t2c-ta').first(), stop = win.locator('.t2c-stop').first()
    await input.waitFor({ timeout: 30000 })
    await win.locator('text=Stop check').first().click()
    await win.locator('.t2-content', { hasText: 'First answer.' }).first().waitFor({ timeout: 15000 })

    stub.script([{ type: 'token', payload: { delta: 'Working.' } }, { type: '__hold' }])
    await input.fill('Do a long task')
    await input.press('Enter')
    await stop.waitFor({ timeout: 10000 })
    await win.locator('.t2-content', { hasText: 'Working.' }).first().waitFor({ timeout: 10000 })
    await input.fill('/compact')
    await input.press('Enter')
    check('a compaction waits for the turn to end', await until(async () => (await win.locator('.t2-userwrap--pending').count()) === 1))

    const pressed = Date.now()
    await stop.click()
    check('Stop answers at once', await until(async () => /正在停止/.test(await stop.innerText()), 600), await stop.innerText())
    console.log(`     feedback after ${Date.now() - pressed} ms`)
    check('without a confirmation Stop can be pressed again', await until(async () => (await stop.isEnabled()) && /尚未确认/.test(await stop.getAttribute('title') || ''), 20000), await stop.getAttribute('title'))
    await win.screenshot({ path: path.join(home, 'unconfirmed.png') })
    const before = aborts.length
    confirms = true
    await stop.click()
    check('the second press sends another stop and ends the turn', await until(async () => aborts.length > before && (await win.locator('.t2c-stop').count()) === 0))
    await win.waitForTimeout(1500)
    check('the queued compaction did not start on its own', retries.length === 0 && stub.seen.runs.length === 1, JSON.stringify(retries))
    check('it is still there and says the queue is paused', /队列已暂停/.test(await win.locator('.t2-stream').first().innerText()))
    await win.screenshot({ path: path.join(home, 'paused.png') })
    await input.fill('Go on')
    await input.press('Enter')
    check('a new message lets the queue go on', await until(async () => retries.length === 1))
    console.log(`screenshots: ${home}`)
  } catch (error) {
    if (win) await win.screenshot({ path: path.join(home, 'failure.png') }).catch(() => {})
    console.log(`screenshots: ${home}`)
    throw error
  } finally { await app?.close().catch(() => {}); await stub.close?.() }
}
main().then(() => process.exit(0), (error) => { console.error(error.message || error); process.exit(1) })
