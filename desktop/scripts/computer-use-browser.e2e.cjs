const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('node:http')
const { spawn } = require('node:child_process')
const electron = require('./lib/launch-electron.cjs')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')

const root = path.resolve(__dirname, '..')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const live = process.argv.includes('--live')
const evidence = process.env.FORSION_BROWSER_TEST_OUT
const liveUrl = process.env.FORSION_BROWSER_TEST_URL
const authPath = path.join(os.homedir(), '.forsion-dev/provider-auth.json')
const product = `<title>Hair dryer</title><h1>Dyson Supersonic</h1><p>£199.00 · 7,000 points</p>
<button onclick="location='/basket'">Add to basket</button>`
const basket = `<title>Basket</title><h1>Basket · 1 item</h1><label>Offer code <input id="coupon"></label>
<button onclick="if (coupon.value === 'DYSON10') total.textContent='£179.10 and 7,000 points'">Apply offer</button>
<p id="total">£199.00</p><a href="/login">Checkout</a>`
const login = `<title>Log in</title><h1>Log in</h1><input aria-label="Password" type="password"><a href="/basket">Done signing in</a>`

async function until(fn, timeout = 16_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await fn()
    if (result) return result
    await sleep(120)
  }
  throw new Error('Timed out waiting for the Forsion browser')
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-browser-cu-'))
  const out = evidence ? path.resolve(evidence) : path.join(temp, 'live')
  assert.ok(!evidence || !fs.existsSync(out), 'Evidence directory must be new')
  const shared = path.join(temp, 'forsion')
  const home = path.join(shared, 'tangu')
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(shared, 'config.json'), JSON.stringify({
    plugins: { global: { 'computer-use': { __enabled: true, jev_enabled: false } } },
  }))
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    if (req.url === '/challenge') {
      res.end('<title>Temporary page</title><body><script>setTimeout(() => location.replace("/denied"), 650)</script></body>')
      return
    }
    if (req.url === '/denied') {
      res.writeHead(403).end('<title>Forbidden</title>')
      return
    }
    if (req.url === '/hydrate') {
      res.end('<title>Hydrating</title><body style="display:none"><h1>Published price</h1><script>setTimeout(() => { document.body.style.display = "" }, 400)</script></body>')
      return
    }
    if (req.url === '/empty') {
      res.end('<title>Only a title</title><body></body>')
      return
    }
    res.end(req.url === '/basket' ? basket : req.url === '/login' ? login : product)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}/product`
  let app
  let client
  try {
    const desktopProfile = path.join(temp, 'profile')
    app = await electron.launch({
      args: [`--user-data-dir=${desktopProfile}`, root],
      cwd: root,
      env: { ...process.env, TANGU_HOME: home, TANGU_BACKEND_URL: 'http://127.0.0.1:1',
        TANGU_HARNESS_QUIET: '1', FORSION_BROWSER_E2E_ORIGIN: new URL(url).origin, FORSION_WORKSPACE_DIR: path.join(temp, 'workspace') },
      timeout: 35_000,
    })
    if (process.env.CHECK_VERBOSE) app.process().stderr.on('data', chunk => process.stderr.write(chunk))
    const win = await app.firstWindow()
    await win.waitForSelector('.dv-groupview', { timeout: 30_000, state: 'attached' })
    const skip = win.locator('button').filter({ hasText: /^(Skip(?: onboarding)?|跳过引导)$/ }).first()
    if (await skip.count()) {
      await skip.evaluate(el => el.click())
      await skip.waitFor({ state: 'hidden' })
    }
    await win.locator('#tangu-splash').waitFor({ state: 'hidden', timeout: 20_000 })
    await win.waitForSelector('.dv-groupview', { timeout: 20_000 })
    const bridgeFile = path.join(shared, 'desktop-bridge.json')
    await until(() => fs.existsSync(bridgeFile))
    const activeBefore = await win.locator('.dv-tab.dv-active-tab').allTextContents()
    await app.evaluate(({ BrowserWindow }) => {
      globalThis.browserFixtureFocus = 0
      for (const win of BrowserWindow.getAllWindows()) win.on('focus', () => { globalThis.browserFixtureFocus += 1 })
    })
    if (live) {
      const agent = path.join(root, '..', 'tangu-agent')
      const env = { ...process.env, FORSION_BROWSER_LIVE_URL: liveUrl || url, FORSION_BROWSER_LIVE_BRIDGE: bridgeFile,
        TANGU_BROWSER_ALLOW_PRIVATE_URLS: liveUrl ? '0' : '1' }
      const task = spawn(process.execPath, ['scripts/live-harness.mjs', '--only', process.argv.includes('--research') ? 'superreading' : 'builtinbrowser',
        '--model', 'codex/gpt-6-luna', '--auth', authPath, '--out', out, '--timeout', '420000'], {
        cwd: agent, env, stdio: 'inherit',
      })
      const code = await new Promise((resolve, reject) => { task.once('error', reject); task.once('exit', resolve) })
      const focus = await app.evaluate(() => globalThis.browserFixtureFocus)
      fs.writeFileSync(path.join(out, 'focus-evidence.json'), JSON.stringify({ focusEvents: focus }))
      assert.equal(focus, 0, 'The browser task activated a Forsion window')
      assert.equal(code, 0, 'Live model failed to verify the checkout and hand it off')
      return
    }
    const bridge = JSON.parse(fs.readFileSync(bridgeFile, 'utf8'))
    assert.equal(bridge.browserControl, true)
    client = new Client({ name: 'browser-cu-e2e', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url), {
      requestInit: { headers: { Authorization: `Bearer ${bridge.token}` } },
    }))
    const invoke = (action, args = {}) => client.callTool({ name: 'computer_use_browser', arguments: { owner: 'fixture', action, ...args } })
    const call = async (action, args) => {
      const r = await invoke(action, args)
      if (r.isError && process.env.CHECK_VERBOSE) console.error(await app.evaluate(({ webContents }) => webContents.getAllWebContents().map(wc => [wc.id, wc.getType(), wc.getURL().split('?')[0]])))
      assert.ok(!r.isError, r.content[0].text)
      return JSON.parse(r.content[0].text)
    }
    const find = (obs, name) => obs.controls.find(control => control.name === name)?.ref
    const click = (obs, name) => call('click', { tab: obs.tab, state: obs.state, ref: find(obs, name) })
    const observe = async (tab) => until(async () => {
      const r = await invoke('observe', { tab })
      return r.isError ? null : JSON.parse(r.content[0].text)
    })
    const openPath = (pathname, args = {}) => call('open', { url: new URL(pathname, url).href, ...args })
    const denied = await openPath('/challenge')
    assert.equal(denied.status, 'handed_off', 'The initial empty 200 must not be reported as a ready document')
    assert.equal(denied.httpStatus, 403)
    assert.equal(denied.state, undefined)
    const hydrated = await openPath('/hydrate')
    assert.equal(hydrated.status, 'ready')
    assert.equal(hydrated.text, 'Published price')
    const narrowed = await call('observe', { tab: hydrated.tab, find: 'No matching text' })
    assert.equal(narrowed.status, 'ready', 'Filtering out content must not make a loaded page unavailable')
    assert.equal(narrowed.text, '')
    const empty = await openPath('/empty')
    assert.equal(empty.status, 'content_unavailable')
    assert.equal(empty.httpStatus, 200)
    assert.equal(empty.state, undefined)
    assert.equal(empty.controls, undefined)
    const interruptNextObservation = destination => app.evaluate(({ BrowserWindow }, url) => {
      const host = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('index.html'))
      host.webContents.once('did-attach-webview', (_event, guest) => {
        const execute = guest.executeJavaScriptInIsolatedWorld
        guest.executeJavaScriptInIsolatedWorld = async () => {
          guest.executeJavaScriptInIsolatedWorld = execute
          if (!url) return new Promise(() => {})
          await guest.loadURL(url)
          throw new Error('Injected observation failure after navigation')
        }
      })
    }, destination)
    await interruptNextObservation(null)
    const stalled = await openPath('/product')
    assert.equal(stalled.status, 'content_unavailable', 'A stalled renderer observation must have a bounded wait')
    assert.equal(stalled.state, undefined)
    assert.equal((await call('observe', { tab: stalled.tab })).status, 'ready')
    await interruptNextObservation(url)
    const replaced = await openPath('/empty')
    assert.equal(replaced.status, 'ready', 'A failed probe should observe the same-origin replacement page')
    assert.match(replaced.text, /Dyson Supersonic/)
    const productState = await call('open', { url })
    const tab = productState.tab
    assert.deepEqual(await win.locator('.dv-tab.dv-active-tab').allTextContents(), activeBefore)
    assert.equal((await invoke('observe', { owner: 'another-conversation', tab })).isError, true)
    await click(productState, 'Add to basket')
    const bag = await observe(tab)
    assert.equal(bag.tab, tab)
    assert.ok(find(bag, 'Offer code'))
    assert.equal((await invoke('click', { tab, state: productState.state, ref: find(productState, 'Add to basket') })).isError, true)
    const filled = await call('fill', { tab, state: bag.state, ref: find(bag, 'Offer code'), text: 'DYSON10' })
    const applied = await click(filled, 'Apply offer')
    assert.match(applied.text, /£179\.10 and 7,000 points/)
    const guestBefore = await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find(wc => wc.getURL() === url).id, new URL('/basket', url).href)
    await click(applied, 'Checkout')
    const handed = await observe(tab)
    assert.equal(handed.status, 'handed_off')
    assert.ok(!handed.controls)
    assert.equal((await invoke('observe', { tab })).isError, true)
    assert.deepEqual(await win.locator('.dv-tab.dv-active-tab').allTextContents(), activeBefore)
    const taskTab = win.locator('.dv-tab').filter({ hasText: /Log in/ }).filter({ hasText: /待接手|Ready for you/ })
    await taskTab.waitFor({ timeout: 8000 })
    await taskTab.evaluate(el => {
      el.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerType: 'mouse', bubbles: true }))
      el.click()
    })
    const resume = win.getByRole('button', { name: /^(交还给助手|Return to assistant)$/ })
    await resume.waitFor({ timeout: 8000 })
    assert.match((await win.locator('.dv-tab.dv-active-tab').allTextContents()).join(), /Log in/)
    if (process.env.FORSION_BROWSER_HANDOFF_SCREENSHOT) {
      await win.screenshot({ path: process.env.FORSION_BROWSER_HANDOFF_SCREENSHOT })
    }
    await win.locator('.browser-actor:visible').last().click()
    await win.locator('.browser-task:visible').waitFor({timeout:5000})
    await win.screenshot({path:require('node:path').join(require('node:os').tmpdir(),'super-browser-panel.png')})
    await win.locator('.browser-task:visible header button').click()
    const idAtLogin = await app.evaluate(({ webContents }, id) => webContents.fromId(id)?.getURL(), guestBefore)
    assert.match(idAtLogin, /\/login$/)
    assert.equal(await app.evaluate(() => globalThis.browserFixtureFocus), 0)
    // Simulate the user's return via the same guest and the visible handoff control.
    await app.evaluate(({ webContents }, id) => webContents.fromId(id).loadURL(webContents.fromId(id).getURL().replace('/login', '/basket')), guestBefore)
    // Use the actual renderer's click handler without bringing the app forward.
    await resume.evaluate(el => el.click())
    await resume.waitFor({ state: 'detached' })
    assert.equal((await observe(tab)).tab, tab)
    await win.getByRole('button',{name:/^(接管此标签|Take over tab)$/}).first().click()
    await resume.waitFor()
    assert.equal((await invoke('observe',{tab})).isError,true)
    await resume.click()
    await resume.waitFor({state:'detached'})
    const research=await openPath('/basket',{owner:'research-first'})
    const second=await openPath('/',{owner:'research-second'})
    assert.notEqual(research.tab,second.tab)
    assert.equal(research.observedUrl,new URL('/basket',url).href)
    assert.equal((await invoke('observe',{owner:'research-second',tab:research.tab})).isError,true)
    assert.equal((await invoke('fill',{owner:'research-first',tab:research.tab,state:research.state,ref:find(research,'Offer code'),text:'test'})).isError,true)
    assert.equal(await app.evaluate(() => globalThis.browserFixtureFocus), 0)
    console.log('PASS empty 200 waited for content or 403; same background tab verified DYSON10, handed off login and resumed with zero focus events')
  } finally {
    await client?.close().catch(() => {})
    await app?.close().catch(() => {})
    server.close()
    fs.rmSync(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
