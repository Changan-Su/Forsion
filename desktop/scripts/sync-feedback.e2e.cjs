// Build with electron-vite, then run this script against the isolated Windows or macOS desktop.
// The main window, settings and IPC are real. Sync and account identity use local fixtures.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { launch } = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')

const root = path.resolve(__dirname, '..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-sync-feedback-'))
const userData = path.join(home, 'profile')
const complete = { ok: true, memory: 'in-sync', logs: [] }
const partial = { ...complete, unreadable: ['human/Settings/', 'human/.legacy-mirror.json'] }
const priorSuccess = 1_760_000_000_000
const status = (lastResult) => ({ available: true, running: false, lastAt: lastResult && Date.now(), lastResult })
const shotDir = process.env.SYNC_FEEDBACK_SHOTS

async function main() {
  let next = partial
  let saved = status(null)
  let releasePost
  let startedPost
  let app
  const stub = await startStubEngine({ override: async ({ path: route, method }) => {
    if (route === '/agent/sync/status') return saved
    if (route === '/agent/sync' && method === 'POST') {
      const result = next
      if (startedPost) { startedPost(); await new Promise((resolve) => { releasePost = resolve }); return result }
      saved = status(result)
      return result
    }
  } })
  try {
    const account = (name) => `${stub.url}::${name}`
    const writeCredentials = (name) => {
      const payload = Buffer.from(JSON.stringify({ sub: name })).toString('base64url')
      fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl: stub.url, token: `fixture.${payload}.local` }))
    }
    writeCredentials('sync-fixture-a')
    fs.writeFileSync(path.join(home, 'cloud-account-settings.json'), JSON.stringify({
      version: 1, accounts: { [account('sync-fixture-a')]: { forsionLastSyncedAt: priorSuccess } },
    }))
    const config = {
      mode: 'external', backendUrl: stub.url, token: 'local-fixture', cloudUrl: stub.url,
    }
    fs.mkdirSync(`${userData}-dev`, { recursive: true })
    fs.writeFileSync(path.join(`${userData}-dev`, 'tangu-desktop-config.json'), JSON.stringify(config))
    app = await launch({
      args: [`--user-data-dir=${userData}`, '--lang=zh-CN', root],
      cwd: root,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url, TANGU_CLOUD_URL: stub.url },
    })
    const main = await app.firstWindow()
    await main.waitForSelector('#root', { timeout: 40_000 })
    assert.equal(await skipOnboarding(main), true)
    const setAccount = (id) => app.evaluate(({ ipcMain, BrowserWindow }, accountId) => {
      ipcMain.removeHandler('auth:status')
      ipcMain.handle('auth:status', () => ({ loggedIn: true, tokenValid: true, accountId, user: { id: accountId, username: accountId } }))
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('auth:changed', { loggedIn: true, committed: true })
    }, id)
    await setAccount(account('sync-fixture-a'))
    const open = async () => {
      const opened = app.waitForEvent('window', { timeout: 20_000 })
      await main.evaluate(() => window.tangu.openFloatingPanel({
        id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: 'forsion/f-sync' },
      }))
      const page = await opened
      await page.locator('[data-setting-anchor="memory-sync"]').waitFor({ timeout: 30_000 })
      return page
    }
    let page = await open()
    let panel = page.locator('[data-setting-anchor="memory-sync"]')
    let action = panel.getByRole('button', { name: /立即同步|Sync now/i })
    let hint = panel.locator('[data-agent-sync-result]')
    const timestamp = () => main.evaluate(async () => (await window.tangu.getConfig()).forsionLastSyncedAt)
    assert.equal(await timestamp(), priorSuccess)
    await action.click()
    await panel.locator('[data-agent-sync-result="partial"]').waitFor()
    assert.match(await hint.innerText(), /human\/Settings\//)
    assert.match(await hint.innerText(), /human\/\.legacy-mirror\.json/)
    assert.equal(await timestamp(), priorSuccess)
    if (shotDir) {
      fs.mkdirSync(shotDir, { recursive: true })
      await panel.screenshot({ path: path.join(shotDir, 'settings-sync-partial.png') })
    }
    console.log('PASS partial POST lists records and preserves the last full-sync time')

    await page.close()
    page = await open()
    panel = page.locator('[data-setting-anchor="memory-sync"]')
    await panel.locator('[data-agent-sync-result="partial"]').waitFor()
    assert.match(await panel.innerText(), /上次同步尝试|Last sync attempt/)
    console.log('PASS reopening settings shows the stored partial attempt')

    action = panel.getByRole('button', { name: /立即同步|Sync now/i })
    hint = panel.locator('[data-agent-sync-result]')
    next = complete
    await action.click()
    await panel.locator('[data-agent-sync-result="success"]').waitFor()
    assert.doesNotMatch(await hint.innerText(), /human\/Settings\//)
    await page.waitForFunction((prior) => window.tangu.getConfig().then((config) => config.forsionLastSyncedAt > prior), priorSuccess)
    console.log('PASS complete result clears all partial detail')

    const postWaiting = new Promise((resolve) => { startedPost = resolve })
    next = partial
    await action.click()
    await postWaiting
    writeCredentials('sync-fixture-b')
    await setAccount(account('sync-fixture-b'))
    await page.waitForFunction((expected) => window.tangu.authStatus().then((s) => s.accountId === expected), account('sync-fixture-b'))
    await page.locator('[data-agent-sync-result]').waitFor({ state: 'detached' })
    const oldResponse = page.waitForResponse((r) => new URL(r.url()).pathname === '/agent/sync' && r.request().method() === 'POST')
    releasePost()
    assert.equal(await (await oldResponse).finished(), null)
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await hint.count(), 0)
    assert.doesNotMatch(await panel.innerText(), /human\/Settings\//)
    assert.equal(await timestamp(), 0)
    console.log('PASS account change clears previous feedback and discards its late POST')
  } finally {
    releasePost?.()
    try { await app?.close() } finally { await stub.close() }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
