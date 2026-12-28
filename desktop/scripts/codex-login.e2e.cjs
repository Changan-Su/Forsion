/** macOS: npm run e2e:codexlogin after building the engine and desktop. Only the OAuth provider and system browser are simulated. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const { once } = require('node:events')
const { tmpdir } = require('node:os')
const path = require('node:path')
const electron = require('./lib/launch-electron.cjs')

async function main() {
  assert.equal(process.platform, 'darwin', 'This test substitutes the macOS open command')
  const root = path.resolve(__dirname, '..')
  const fixture = fs.mkdtempSync(path.join(tmpdir(), 'codex-login-'))
  const home = path.join(fixture, 'home')
  fs.mkdirSync(home)
  const out = process.env.OUT || fs.mkdtempSync(path.join(tmpdir(), 'codex-login-shots-'))
  fs.mkdirSync(out, { recursive: true })
  let exchanges = 0
  const provider = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/token' && req.method === 'POST') {
      exchanges++
      res.end(JSON.stringify({ access_token: 'fixture' }))
    } else if (req.url.startsWith('/models?')) {
      res.end(JSON.stringify({ models: [{ slug: 'fixture-model', visibility: 'list' }] }))
    } else res.writeHead(404).end()
  })
  let app
  try {
    provider.listen(0, '127.0.0.1')
    await once(provider, 'listening')
    const base = 'http://127.0.0.1:' + provider.address().port
    app = await electron.launch({
      args: [root, '--user-data-dir=' + path.join(fixture, 'ud'), '--lang=zh-CN'], cwd: root,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: '', TANGU_CLOUD_URL: 'http://127.0.0.1:9',
        FORSION_WORKSPACE_DIR: path.join(fixture, 'workspace'), TANGU_HARNESS_QUIET: '1' },
    })
    const win = await app.firstWindow()
    await win.locator('.ob-flow[data-step="intro"] [data-ob-primary]').click({ timeout: 60000 })
    const codex = win.locator('[data-channel="codex"]')
    await codex.waitFor()
    await win.waitForFunction(async () => (await window.tangu.backendStatus()).state === 'ready')
    const pid = await win.evaluate(async () => (await window.tangu.backendStatus()).pid)
    await app.evaluate((_, { file, base }) => {
      const mod = process.getBuiltinModule('module')
      const cp = process.getBuiltinModule('child_process')
      const provider = mod.createRequire(file)(file).OAUTH_PROVIDERS.codex
      Object.assign(provider, { authorizationEndpoint: base + '/authorize', tokenEndpoint: base + '/token', baseUrl: base })
      const spawn = cp.spawn
      cp.spawn = function (cmd, args, ...rest) {
        if (cmd !== 'open') return spawn.call(this, cmd, args, ...rest)
        const auth = new URL(args[0])
        if (auth.origin !== base || auth.searchParams.get('redirect_uri') !== 'http://localhost:1455/auth/callback') {
          throw new Error('Unexpected sign-in target')
        }
        const callback = new URL(auth.searchParams.get('redirect_uri'))
        callback.searchParams.set('code', 'fixture-code')
        callback.searchParams.set('state', auth.searchParams.get('state'))
        globalThis.callbackResult = fetch(callback).then(async r => ({ status: r.status, text: await r.text() }))
        return { on() {}, unref() {} }
      }
      mod.syncBuiltinESMExports()
    }, { file: path.resolve(root, '../tangu-agent/dist/llm/providerOAuth.js'), base })
    await codex.click()
    await win.waitForSelector('[data-channel="codex"].on, .ob3-feedback[role="status"]', { timeout: 60000 })
    assert.equal(await codex.evaluate(el => el.classList.contains('on')), true, 'Onboarding did not mark Codex connected')
    const callback = await app.evaluate(() => globalThis.callbackResult)
    assert.equal(callback.status, 200)
    assert.match(callback.text, /登录成功|Signed in/)
    assert.equal(exchanges, 1)
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'provider-auth.json'), 'utf8'))
    assert.deepEqual(saved.codex.modelIds, ['fixture-model'])
    const status = await win.evaluate(async () => window.tangu.backendStatus())
    assert.equal(status.state, 'ready')
    assert.notEqual(status.pid, pid)
    const loaded = await win.evaluate(async () => {
      const cfg = await window.tangu.getConfig()
      if (cfg.mode !== 'managed' || new URL(cfg.backendUrl).hostname !== '127.0.0.1') return false
      const response = await fetch(new URL('/agent/models?app_id=tangu', cfg.backendUrl), {
        headers: { Authorization: 'Bearer ' + cfg.token }, redirect: 'error', signal: AbortSignal.timeout(15000),
      })
      return response.ok && (await response.json()).models.some(model => model.id === 'codex/fixture-model')
    })
    assert.equal(loaded, true, 'Restarted engine does not offer the signed-in Codex model')
    await win.screenshot({ path: path.join(out, 'connected.png') })
    await win.reload()
    await win.waitForFunction(async () => (await window.tangu.authProviders()).some(p => p.id === 'codex' && p.loggedIn))
    console.log('PASS Codex callback, catalog, managed restart and login status after reload', out)
  } catch (err) {
    await app?.windows()[0]?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {})
    console.error('Screenshots', out)
    throw err
  } finally {
    await app?.close()
    provider.close()
    fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 5 })
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
