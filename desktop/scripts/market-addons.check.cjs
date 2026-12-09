/**
 * Store detail page → "Add-ons" tab, in a real Electron window against a real Forsion test server (never production).
 * The server must have the market add-ons switch available and seeded data (a "Flashcards" plugin with add-ons of two
 * kinds, one built into a newer Flashcards release, a "Reader" plugin with more than 20 add-ons, an "Outline view"
 * plugin with none). Isolated TANGU_HOME; the real HOME stays (a temp HOME makes macOS ask for the login keychain).
 *
 *   ADDONS_SERVER=http://127.0.0.1:<port>      the test server's origin (localhost only)
 *   ADDONS_FIXTURES=<dir>                       tokens.json ({ lin, admin: { token } }), ids.json, ids-c1.json
 *   ADDONS_EXTEND=<unpacked Extend package>     optional; otherwise the Extend bundled with the build is seeded
 *   node scripts/market-addons.check.cjs [--out=<dir>] [--app=<built desktop dir>] [--off] [--lang=en] [--dark] [--skin=<id>]
 *
 * Default (switch on): walks the tab — rows and marks, kind chips, sort, paging, empty, closed, a failed load and its
 * retry, opening an add-on's own page, a narrow window — with screenshots.
 * --off: the switch must be off; asserts the detail page has no "Add-ons" tab and writes the page's normalised DOM and
 * the cloud requests it made to <out>, so two builds (--app=…) can be diffed.
 * Run it under the GUI lock: node <repo root>/.claude/hooks/devlock.cjs run --vehicle=e2e --what=market-addons --eta=5 -- node scripts/market-addons.check.cjs
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const arg = (name) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : '' }
const flag = (name) => process.argv.includes(`--${name}`)
const APP = path.resolve(arg('app') || path.join(__dirname, '..'))
const OUT = path.resolve(arg('out') || path.join(os.tmpdir(), 'forsion-market-addons'))
const OFF = flag('off')
const LANG = arg('lang') === 'en' ? 'en' : 'zh'
const MODE = flag('dark') ? 'dark' : 'light'
const SKIN = arg('skin')
const SERVER = (process.env.ADDONS_SERVER || '').replace(/\/+$/, '')
const FIX = process.env.ADDONS_FIXTURES || ''
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(SERVER) || !fs.existsSync(path.join(FIX, 'tokens.json'))) {
  console.error('Set ADDONS_SERVER=http://127.0.0.1:<port> (a local test server) and ADDONS_FIXTURES=<dir with tokens.json / ids.json / ids-c1.json>')
  process.exit(2)
}
if (!fs.existsSync(path.join(APP, 'out/main'))) { console.error(`No build in ${APP}/out: npm run build first`); process.exit(2) }
const electron = require(path.join(APP, 'scripts/lib/launch-electron.cjs'))
const { startStubEngine } = require(path.join(APP, 'scripts/lib/stub-engine.cjs'))
const { skipOnboarding } = require(path.join(APP, 'scripts/lib/skip-onboarding.cjs'))

const read = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'))
const TOKENS = read('tokens.json')
const IDS = read('ids.json')
const C1 = fs.existsSync(path.join(FIX, 'ids-c1.json')) ? read('ids-c1.json') : {}
const api = async (who, method, p, body) => {
  const r = await fetch(`${SERVER}/api${p}`, { method, headers: { Authorization: `Bearer ${TOKENS[who].token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: await r.json().catch(() => null) }
}
const T = LANG === 'en'
  ? { tab: 'Add-ons', empty: 'No one has built an add-on for this plugin yet.', fail: 'Could not load the add-ons.', retry: 'Reload', closed: 'The author of this plugin has closed add-ons', more: /^Load more \(\d+ left\)$/, pinned: 'Pinned', rec: 'Recommended by the author', by: 'By the author', built: 'Built into 1.5.0' }
  : { tab: '拓展', empty: '还没有人给这个插件做拓展。', fail: '没读到拓展。', retry: '重新加载', closed: '这个插件的作者关闭了拓展', more: /^加载更多（还有 \d+ 个）$/, pinned: '置顶', rec: '作者推荐', by: '作者出品', built: '已并入 1.5.0' }
const CJK = /[㐀-鿿]/

let failed = 0
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`) }

// ───────────────────────── C2: subscribing (--subscribe / --subscribe-shots / --restore-neg=on|off) ─────────────────────────
// Needs ids-c2.json (seed-c2.mjs). Signed in as lin (a subscriber, and the author of "Tally notes").
//   --subscribe          the two real flows: subscribe → installed → listed in the settings section → runs on Tally →
//                        unsubscribe (Tally unaffected); then a fresh home: Tally absent → nothing, Tally present → restored
//                        with one summary. Plus the confirm card's states and Store › Installed (subscribed add-ons).
//   --subscribe-shots    screenshots only (rows, the confirm card, Store › Installed) in a fresh home: --dark / --lang=en / --narrow
//   --restore-neg=off|on startup + sign-in (account switch) request set, settled on a probe plugin having loaded + 3 s quiet;
//                        writes <out>/<tag>-restore-<off|on>-calls.txt (sorted, ids normalised) to diff against main's build
const C2_MODE = flag('subscribe') || flag('restore-only') ? 'subscribe' : flag('subscribe-shots') ? 'shots' : flag('switch-off') ? 'switchoff' : arg('restore-neg') ? 'neg' : ''
const NEG_ADDONS = arg('restore-neg') === 'on'
const NARROW = flag('narrow')
const C2 = C2_MODE && fs.existsSync(path.join(FIX, 'ids-c2.json')) ? read('ids-c2.json') : {}
const S = LANG === 'en'
  ? { subscribe: 'Subscribe', subscribed: 'Subscribed', own: 'You made this', installedNav: 'Installed', withBase: 'Install "Tally", then subscribe', restored: 'Installed 1 subscribed add-ons on this device.', here: 'Installed here', delisted: 'Delisted; the copy here keeps working', unsub: 'Unsubscribe', notHere: 'Not on this device yet', installHere: 'Install here' }
  : { subscribe: '订阅', subscribed: '已订阅', own: '这是你自己做的', installedNav: '已安装', withBase: '先装「Tally」再订阅', restored: '装回了 1 个订阅的拓展。', here: '已装在这台', delisted: '已下架，本机这份照常用', unsub: '退订', notHere: '还没装到这台', installHere: '装到这台' }

/** A fresh isolated home: Extend (optional), a probe plugin (its load = the plugins have loaded), the shell config, sign-in. */
function c2Home(stubUrl, { addonsOn = true, who = 'lin' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-market-c2-'))
  if (process.env.ADDONS_EXTEND) fs.cpSync(process.env.ADDONS_EXTEND, path.join(home, 'plugins', 'forsion-extend'), { recursive: true })
  const probe = path.join(home, 'plugins', 'c2-probe')
  fs.mkdirSync(probe, { recursive: true })
  fs.writeFileSync(path.join(probe, 'manifest.json'), JSON.stringify({ id: 'c2-probe', name: 'C2 probe', version: '1.0.0', apiVersion: 1, main: 'main.js' }))
  fs.writeFileSync(path.join(probe, 'main.js'), 'globalThis.__c2probe = (globalThis.__c2probe || 0) + 1\n')
  const ud = path.join(home, 'userdata-dev')
  fs.mkdirSync(ud, { recursive: true })
  fs.writeFileSync(path.join(ud, 'tangu-desktop-config.json'), JSON.stringify({ mode: 'external', backendUrl: stubUrl, token: 'c2-check', pluginAddonsEnabled: addonsOn }))
  if (who) fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl: SERVER, token: TOKENS[who].token }))
  return home
}
const signIn = (home, who) => fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl: SERVER, token: TOKENS[who].token }))

/** Launch on a home; every cloud call (main-process fetch and the renderer's own requests to the test server) is listed. */
async function c2Launch(home, stubUrl, logs) {
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, `--lang=${LANG === 'en' ? 'en-US' : 'zh-CN'}`, APP],
    cwd: APP,
    env: { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: SERVER, TANGU_BACKEND_URL: stubUrl, TANGU_HARNESS_QUIET: '1' },
    timeout: 90_000,
  })
  for (const s of [app.process().stdout, app.process().stderr]) s?.on('data', (d) => logs.push(String(d)))
  await app.evaluate(({ session }, server) => {
    globalThis.addonsBlocked = []; globalThis.addonsCalls = []; globalThis.addonsFail = false
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*.forsion.net/*', '*://forsion.net/*'] }, (d, cb) => { globalThis.addonsBlocked.push(d.url); cb({ cancel: true }) })
    session.defaultSession.webRequest.onCompleted({ urls: [`${server}/*`] }, (d) => { try { const x = new URL(d.url); globalThis.addonsCalls.push(`R ${d.method} ${x.pathname}${x.search} ${d.statusCode}`) } catch { /* */ } })
    const f = globalThis.fetch
    globalThis.fetch = (u, o) => {
      const url = String(u?.url || u)
      let host = ''
      try { host = new URL(url).hostname } catch { /* relative */ }
      if (/(^|\.)forsion\.net$/.test(host)) { globalThis.addonsBlocked.push(url); return Promise.reject(new Error('blocked by the check')) }
      const p = f(u, o)
      p.then((r) => { try { const x = new URL(url); globalThis.addonsCalls.push(`${String(o?.method || 'GET').toUpperCase()} ${x.pathname}${x.search} ${r.status}`) } catch { /* not a URL */ } }, () => {})
      return p
    }
  }, SERVER)
  const win = await app.firstWindow({ timeout: 120_000 })
  await win.waitForSelector('#root', { timeout: 30_000 })
  // Notices are short-lived (an info one is gone in 5 s): note every element added to the main window that carries the
  // restore summary, from the start (the restore can finish while the onboarding check below is still waiting).
  await win.evaluate((needle) => {
    globalThis.__c2notes = []
    new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.textContent || '').includes(needle)) globalThis.__c2notes.push(n.textContent) }).observe(document.body, { childList: true, subtree: true })
  }, S.restored)
  check('onboarding skipped', await skipOnboarding(win))
  await app.evaluate(({ nativeTheme }, m) => { nativeTheme.themeSource = m }, MODE)
  await win.evaluate((m) => localStorage.setItem('forsion_theme_pref', m), MODE)
  return { app, win }
}
const calls = (app) => app.evaluate(() => globalThis.addonsCalls.slice())
/** The plugins have loaded in the main window (the probe ran), then no new cloud call for `quietMs` (at most `maxMs`). */
async function settle(app, win, quietMs = 3000, maxMs = 30_000) {
  await win.waitForFunction(() => (globalThis.__c2probe || 0) > 0, null, { timeout: 60_000 })
  const start = Date.now()
  let n = (await calls(app)).length, last = Date.now()
  while (Date.now() - start < maxMs) {
    await win.waitForTimeout(250)
    const m = (await calls(app)).length
    if (m !== n) { n = m; last = Date.now() } else if (Date.now() - last >= quietMs) break
  }
}
const apiCalls = (list) => list.filter((c) => c.includes('/api/')).map((c) => c.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>'))

async function c2Store(app, win, params, until) {
  await win.evaluate((p) => window.tangu.openFloatingPanel({ id: 'market', title: 'Market', builtin: 'market', params: { ...p, nonce: Date.now() } }), params)
  for (let i = 0; i < 120; i++) {
    for (const w of app.windows()) {
      if (!w.url().includes('window=floating')) continue
      if (await until(w).catch(() => false)) { await w.emulateMedia({ colorScheme: MODE }); await w.waitForTimeout(500); return w }
    }
    await win.waitForTimeout(250)
  }
  throw new Error(`the store window never showed ${JSON.stringify(params)}`)
}
const detailOf = (app, win, itemId, name) => c2Store(app, win, { itemId }, async (w) => (await w.locator('.mk-detail h2').first().innerText({ timeout: 200 })).trim() === name)
async function installedTab(app, win) {
  const sp = await c2Store(app, win, {}, async (w) => await w.locator('.mk-body').count() > 0 && await w.locator('.mk-detail').count() === 0)
  await sp.locator('.settings-nav-group button', { hasText: S.installedNav }).first().click()
  await sp.waitForTimeout(1200)
  return sp
}
async function addonsTab(sp) {
  await sp.locator('[data-market-detail-tab="addons"]').waitFor({ timeout: 15_000 })
  await sp.locator('[data-market-detail-tab="addons"]').click()
  await sp.locator('[data-market-addon]').first().waitFor({ timeout: 15_000 })
}
const row = (sp, id) => sp.locator(`[data-market-addon="${id}"]`)
async function c2Resize(app, sp, w, h) {
  await app.evaluate(({ BrowserWindow }, [url, w, h]) => { BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url)?.setContentSize(w, h) }, [sp.url(), w, h])
  await sp.setViewportSize({ width: w, height: h }).catch(() => {})
  await sp.waitForTimeout(400)
}
async function c2Shot(sp, name) {
  await sp.waitForTimeout(350)
  const f = path.join(OUT, `${LANG}-${MODE}${NARROW ? '-narrow' : ''}-c2-${name}.png`)
  await sp.screenshot({ path: f })
  const wide = await sp.evaluate(() => { const vw = document.documentElement.clientWidth; return [...document.querySelectorAll('.mk-addons *, .mk-subs *, .mk-addon-confirm *')].filter((e) => e.getBoundingClientRect().right > vw + 1).length })
  console.log('shot', f, wide ? `overflow in ${wide} element(s)` : '')
  return wide
}
const installedHere = (win) => win.evaluate(async () => ((await window.tangu.marketInstalled())['amadeus-plugin'] || []).map((x) => x.slug))
const c2State = (win) => win.evaluate(() => ({ ...(globalThis.__c2 || {}) }))
async function runPalette(win, query, until) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await win.keyboard.press('Meta+K'); await win.waitForTimeout(500)
    await win.keyboard.type(query, { delay: 20 }); await win.waitForTimeout(700)
    await win.keyboard.press('Enter')
    for (let i = 0; i < 32; i++) { if (await until()) return true; await win.waitForTimeout(250) }
    await win.keyboard.press('Escape').catch(() => {}); await win.waitForTimeout(800)
  }
  return false
}
async function waitUntil(fn, ms = 20_000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 250)) } return false }
const subscribedIds = async () => ((await api('lin', 'GET', '/market/subscriptions')).json?.items || []).map((x) => x.itemId)

async function runC2() {
  fs.mkdirSync(OUT, { recursive: true })
  if ((await (await fetch(`${SERVER}/api/features`)).json()).market_addons !== true) throw new Error('the server switch must be on')
  if (C2_MODE !== 'neg' && !C2.tally) throw new Error('ids-c2.json missing: run seed-c2.mjs')
  const stub = await startStubEngine({ models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const homes = []
  const logs = []
  let app = null, sp = null
  const close = async () => { if (app) await app.close().catch(() => {}); app = null; sp = null }
  const errors = []
  const watch = (w) => w.on('pageerror', (e) => errors.push(String(e?.message || e)))
  try {
    if (C2_MODE === 'neg') {
      // startup (signed in as lin) + a sign-in as another account; Tally is not here, so nothing gets installed either way
      const home = c2Home(stub.url, { addonsOn: NEG_ADDONS }); homes.push(home)
      ;({ app } = await c2Launch(home, stub.url, logs))
      const win = app.windows().find((w) => !w.url().includes('window=')) || await app.firstWindow()
      await settle(app, win)
      const startup = apiCalls(await calls(app))
      signIn(home, 'kai')
      await waitUntil(async () => apiCalls(await calls(app)).length > startup.length, 15_000)
      await settle(app, win)
      const all = apiCalls(await calls(app))
      const after = all.slice(startup.length)
      const file = path.join(OUT, `${LANG}-${MODE}-restore-${NEG_ADDONS ? 'on' : 'off'}-calls.txt`)
      fs.writeFileSync(file, ['# startup', ...[...startup].sort(), '# after signing in as another account', ...[...after].sort()].join('\n') + '\n')
      console.log('calls written', file)
      const subs = all.filter((c) => c.includes('/api/market/subscriptions'))
      if (NEG_ADDONS) check('switch on: asks the subscriptions at startup and again after the sign-in', startup.some((c) => c.includes('/api/market/subscriptions')) && after.some((c) => c.includes('/api/market/subscriptions')), subs.join(' | '))
      else check('switch off: not one subscriptions / mine request', !all.some((c) => /\/api\/market\/(subscriptions|mine)/.test(c)), subs.join(' | '))
      check('nothing installed', !(await installedHere(win)).some((s) => s.startsWith('market-')))
    } else if (C2_MODE === 'switchoff') {
      // "Plugin add-ons" off on this device (the default): the rows can be looked at; the card says to turn the switch on
      // first and links to it; the link opens Settings there and never flips it; Store › Installed says the same
      const home = c2Home(stub.url, { addonsOn: false }); homes.push(home)
      const L = await c2Launch(home, stub.url, logs); app = L.app
      await settle(app, L.win)
      check('switch off: no subscriptions request at startup', !apiCalls(await calls(app)).some((c) => c.includes('/api/market/subscriptions')))
      sp = await detailOf(app, L.win, C2.tally, 'Tally'); watch(sp)
      await c2Resize(app, sp, 1280, 900)
      await addonsTab(sp)
      // "Tally pro": lin does not subscribe to it (after --subscribe lin does to "Tally extra", whose button would unsubscribe)
      await waitUntil(async () => await row(sp, C2.pro).locator('[data-addon-subscribe="off"]').count() === 1, 15_000)
      await row(sp, C2.pro).locator('[data-addon-subscribe="off"]').click()
      await sp.locator('[data-addon-confirm]').waitFor()
      check('card: "turn on plugin add-ons first", cannot subscribe', await sp.locator('[data-addon-confirm-note="switch-off"]').count() === 1 && await sp.locator('[data-addon-confirm-go]').isDisabled())
      await c2Shot(sp, 'switchoff-1-card')
      await sp.locator('[data-addon-open-setting]').click()
      let st = null
      check('the link opens Settings at the plugin add-ons switch', await waitUntil(async () => {
        for (const w of app.windows()) if (w.url().includes('window=floating') && await w.locator('[data-plugin-addons-switch]').count().catch(() => 0)) { st = w; return true }
        return false
      }, 20_000))
      if (st) { await st.emulateMedia({ colorScheme: MODE }); await st.waitForTimeout(500); await st.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-c2-switchoff-2-settings.png`) }) }
      check('the link did not flip the switch', (await L.win.evaluate(async () => (await window.tangu.getConfig()).pluginAddonsEnabled)) !== true)
      sp = await installedTab(app, L.win); watch(sp)
      await sp.locator('[data-market-subscriptions]').waitFor({ timeout: 15_000 })
      check('Store › Installed: says plugin add-ons are off, offers no installing', await sp.locator('[data-subscriptions-switch-off]').count() === 1 && await sp.locator('[data-subscription-install]').count() === 0)
      await c2Shot(sp, 'switchoff-3-installed')
      check('still nothing installed', !(await installedHere(L.win)).some((x) => x.startsWith('market-')))
    } else if (C2_MODE === 'shots') {
      const home = c2Home(stub.url); homes.push(home)
      const L = await c2Launch(home, stub.url, logs); app = L.app
      await settle(app, L.win)
      sp = await detailOf(app, L.win, C2.tally, 'Tally'); watch(sp)
      // size first, then open the page again (the Store picks its narrow layout when it mounts, as in C1's narrow shot)
      await c2Resize(app, sp, NARROW ? 390 : 1280, NARROW ? 844 : 900)
      sp = await detailOf(app, L.win, C2.tally, 'Tally')
      await addonsTab(sp)
      check('rows carry their buttons', await waitUntil(async () => await row(sp, C2.pro).locator('[data-addon-subscribe]').count() === 1 && await row(sp, C2.notes).locator('[data-addon-own]').count() === 1, 15_000))
      check('rows: nothing sticks out sideways', await c2Shot(sp, '1-rows') === 0)
      // the card for "Tally extra" (installs Tally first, then subscribes) while lin has not subscribed to it yet, i.e. on a
      // fresh seed before --subscribe; after that its button unsubscribes, so fall back to "Tally pro" (a blocked card)
      const cardRow = await row(sp, C2.extra).locator('[data-addon-subscribe="off"]').count() === 1 ? C2.extra : C2.pro
      await row(sp, cardRow).locator('[data-addon-subscribe="off"]').click()
      await sp.locator('[data-addon-confirm]').waitFor()
      check('confirm card: nothing sticks out sideways', await c2Shot(sp, '2-card') === 0)
      await sp.keyboard.press('Escape')
      sp = await installedTab(app, L.win)
      await sp.locator('[data-market-subscriptions]').waitFor({ timeout: 15_000 })
      check('Store › Installed: nothing sticks out sideways', await c2Shot(sp, '3-installed') === 0)
      if (LANG === 'en') check('English: no Chinese in the subscribed list', !CJK.test(await sp.locator('[data-market-subscriptions]').innerText()))
    } else {
      // ── flow 1: subscribe → installed → settings → runs on Tally → Store › Installed → unsubscribe ──
      // (--restore-only: skip to flow 2; lin must already subscribe to "Tally extra")
      let L, win
      if (!flag('restore-only')) {
      const home = c2Home(stub.url); homes.push(home)
      L = await c2Launch(home, stub.url, logs); app = L.app
      win = L.win
      await settle(app, win)
      const boot = apiCalls(await calls(app))
      check('startup: the restore asked for the subscriptions (signed in, switch on)', boot.some((c) => c.includes('GET /api/market/subscriptions 200')), boot.join(' | '))
      check('startup: Tally is not here, so nothing was restored', !(await installedHere(win)).some((s) => s.startsWith('market-')))
      sp = await detailOf(app, win, C2.tally, 'Tally'); watch(sp)
      await c2Resize(app, sp, 1280, 900)
      await addonsTab(sp)
      check('rows: Subscribe on others\' add-ons, "You made this" on lin\'s, Subscribed where lin already is',
        (await row(sp, C2.extra).locator('[data-addon-subscribe]').innerText()).trim() === S.subscribe
        && (await row(sp, C2.notes).locator('[data-addon-own]').innerText()).trim() === S.own && await row(sp, C2.notes).locator('[data-addon-subscribe]').count() === 0
        && (await row(sp, C2.old).locator('[data-addon-subscribe]').getAttribute('data-addon-subscribe')) === 'on')
      await c2Shot(sp, '1-rows')
      // "Tally pro" needs Tally 9.0.0; the Store has 1.2.0 and Tally is not here: the card offers to install it first, and
      // going ahead reads the Store version before installing anything → says why, installs and subscribes nothing
      await row(sp, C2.pro).locator('[data-addon-subscribe]').click(); await sp.locator('[data-addon-confirm]').waitFor()
      await waitUntil(async () => await sp.locator('[data-addon-confirm-base="missing"]').count() === 1, 10_000)
      await sp.locator('[data-addon-confirm-go]').click()
      check('card: Tally\'s Store version is below what "Tally pro" needs → says so; nothing installed or subscribed',
        await waitUntil(async () => await sp.locator('[data-addon-confirm-note="error"]').count() === 1, 15_000)
        && !(await installedHere(win)).some((s) => s.startsWith('market-')) && !(await subscribedIds()).includes(C2.pro),
        await sp.locator('[data-addon-confirm-note="error"]').innerText().catch(() => ''))
      await c2Shot(sp, '4-card-store-old')
      await sp.keyboard.press('Escape'); await sp.locator('[data-addon-confirm]').waitFor({ state: 'detached' })
      // subscribe "Tally extra": Tally is missing → installed first
      await row(sp, C2.extra).locator('[data-addon-subscribe]').click(); await sp.locator('[data-addon-confirm]').waitFor()
      await waitUntil(async () => await sp.locator('[data-addon-confirm-base="missing"]').count() === 1, 10_000)
      check('card: Tally is not here → "Install Tally, then subscribe"', (await sp.locator('[data-addon-confirm-go]').innerText()).trim() === S.withBase)
      await c2Shot(sp, '4-card-missing')
      await sp.locator('[data-addon-confirm-go]').click()
      check('subscribed: the row now says Subscribed', await waitUntil(async () => (await row(sp, C2.extra).locator('[data-addon-subscribe]').getAttribute('data-addon-subscribe')) === 'on', 60_000))
      const slugs = await installedHere(win)
      check('installed through the Store: Tally, then "Tally extra"', slugs.includes(`market-${C2.tally}`) && slugs.includes(`market-${C2.extra}`), JSON.stringify(slugs))
      check('recorded on the account', (await subscribedIds()).includes(C2.extra))
      // the store install path for add-ons: facts
      const facts = await win.evaluate(async () => (await window.amadeus.listPlugins()).filter((p) => /^market-/.test(p.dir || p.id)).map((p) => ({ id: p.id, dir: p.dir, packageId: p.packageId, version: p.version, apiVersion: p.apiVersion, extends: p.extends ?? null, blocked: p.blocked ?? null, blockedReason: p.blockedReason ?? null })))
      // the add-on tries ctx.base.data.read() at setup (seed-c2): what a Store-installed add-on gets
      await waitUntil(async () => !!(await c2State(win)).dataRead, 15_000)
      const dataRead = (await c2State(win)).dataRead ?? null
      fs.writeFileSync(path.join(OUT, 'c2-install-facts.json'), JSON.stringify({ home: '<temp>', dirs: fs.readdirSync(path.join(home, 'plugins')), plugins: facts, dataRead }, null, 2))
      console.log('base data read by the Store-installed add-on:', dataRead)
      console.log('facts', JSON.stringify(facts))
      check('it runs in the main window (its setup ran)', await waitUntil(async () => ((await c2State(win)).extraUp || 0) >= 1, 30_000), JSON.stringify(await c2State(win)))
      check('it runs on Tally: Tally\'s command, then the add-on after it', await runPalette(win, 'Tally: count one', async () => { const s = await c2State(win); return s.tally >= 1 && s.extraAfter >= 1 }), JSON.stringify(await c2State(win)))
      // its own page says Subscribed (the Store's detail read is anonymous; this asks the signed-in one)
      sp = await detailOf(app, win, C2.extra, 'Tally extra'); watch(sp)
      check('its own page: Subscribed', await waitUntil(async () => (await sp.locator('.mk-detail-sidebar [data-addon-subscribe]').getAttribute('data-addon-subscribe')) === 'on', 15_000))
      await c2Shot(sp, '5-addon-page')
      // the card's states (Tally is here now), without subscribing
      sp = await detailOf(app, win, C2.tally, 'Tally'); watch(sp)
      await addonsTab(sp)
      await row(sp, C2.pro).locator('[data-addon-subscribe]').click(); await sp.locator('[data-addon-confirm]').waitFor()
      check('card: Tally 1.2.0 too old for "Tally pro" (needs 9.0.0) → explained, cannot subscribe', await waitUntil(async () => await sp.locator('[data-addon-confirm-base="old"]').count() === 1, 10_000) && await sp.locator('[data-addon-confirm-note="blocked"]').count() >= 1 && await sp.locator('[data-addon-confirm-go]').isDisabled())
      await c2Shot(sp, '2-card-pro'); await sp.keyboard.press('Escape'); await sp.waitForTimeout(300)
      await row(sp, C2.future).locator('[data-addon-subscribe]').click(); await sp.locator('[data-addon-confirm]').waitFor()
      check('card: Forsion too old for "Tally future" → explained, cannot subscribe', (await sp.locator('[data-addon-confirm-row="app"]').getAttribute('data-addon-confirm-compat')) === 'version' && await sp.locator('[data-addon-confirm-go]').isDisabled())
      await c2Shot(sp, '3-card-version'); await sp.keyboard.press('Escape'); await sp.waitForTimeout(300)
      // the settings section on Tally's page
      await win.evaluate((t) => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: t, nonce: Date.now() } }), `fplugin:market-${C2.tally}`)
      let st = null
      check('listed in Tally\'s settings section', await waitUntil(async () => {
        for (const w of app.windows()) if (w.url().includes('window=floating') && await w.locator(`[data-setting-anchor^="plugin-addon:"]`).count()) { st = w; return true }
        return false
      }, 20_000))
      if (st) { await st.emulateMedia({ colorScheme: MODE }); await st.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-c2-6-settings.png`) }); console.log('settings anchors', JSON.stringify(await st.locator('[data-setting-anchor^="plugin-addon:"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-setting-anchor'))))) }
      // absorbed (C1's Cloze cards under Flashcards 1.5.0)
      sp = await detailOf(app, win, IDS.flashcards, 'Flashcards'); watch(sp)
      await addonsTab(sp)
      await row(sp, IDS.cloze).locator('[data-addon-subscribe]').click(); await sp.locator('[data-addon-confirm]').waitFor()
      check('card: built into the original → said, still subscribable', await sp.locator('[data-addon-confirm-note="absorbed"]').count() === 1)
      await c2Shot(sp, '7-card-absorbed'); await sp.keyboard.press('Escape')
      // Store › Installed: subscribed add-ons; install "Tally old" here, then the Store deletes it
      sp = await installedTab(app, win); watch(sp)
      await sp.locator('[data-market-subscriptions]').waitFor({ timeout: 15_000 })
      const status = (id) => sp.locator(`[data-subscription="${id}"] .mk-subs-status`).innerText()
      check('Store › Installed: "Tally extra" installed here; "Tally old" not yet', (await status(C2.extra)).trim() === S.here && (await status(C2.old)).trim() === S.notHere)
      await c2Shot(sp, '8-installed')
      await sp.locator(`[data-subscription-install="${C2.old}"]`).click(); await sp.locator('[data-addon-confirm]').waitFor()
      await sp.locator('[data-addon-confirm-go="install"]').click()
      check('"Tally old" installed here from the list', await waitUntil(async () => (await installedHere(win)).includes(`market-${C2.old}`), 60_000))
      const del = await api('admin', 'DELETE', `/admin/market/items/${C2.old}`)
      check('the Store deletes "Tally old"', del.status < 300, JSON.stringify(del))
      sp = await installedTab(app, win)
      await sp.locator(`[data-subscription="${C2.old}"]`).waitFor({ timeout: 15_000 })
      check('deleted from the Store: named after the local copy, which keeps working', (await status(C2.old)).trim() === S.delisted && (await sp.locator(`[data-subscription="${C2.old}"] .mk-addon-name`).innerText()).trim() === 'Tally old', await status(C2.old))
      await c2Shot(sp, '9-delisted')
      // unsubscribe "Tally extra" from its row
      sp = await detailOf(app, win, C2.tally, 'Tally'); watch(sp)
      await addonsTab(sp)
      await row(sp, C2.extra).locator('[data-addon-subscribe="on"]').click()
      await sp.locator('[data-uninstall-dialog]').waitFor()
      await c2Shot(sp, '10-unsubscribe')
      await sp.locator('[data-uninstall-dialog] .dialog-btn[data-danger]').click()
      check('unsubscribed: the row says Subscribe again', await waitUntil(async () => (await row(sp, C2.extra).locator('[data-addon-subscribe]').getAttribute('data-addon-subscribe')) === 'off', 30_000))
      check('off the account', !(await subscribedIds()).includes(C2.extra))
      const after = await installedHere(win)
      check('its copy is gone; Tally stays', !after.includes(`market-${C2.extra}`) && after.includes(`market-${C2.tally}`), JSON.stringify(after))
      const before = await c2State(win)
      check('Tally still counts; the add-on no longer runs after it', await runPalette(win, 'Tally: count one', async () => (await c2State(win)).tally > before.tally) && (await c2State(win)).extraAfter === before.extraAfter, JSON.stringify({ before, now: await c2State(win) }))
      await close()
      }

      // ── flow 2: a fresh home signed in to the same account ──
      const put = await api('lin', 'PUT', `/market/items/${C2.extra}/subscription`)
      check('(lin subscribes to "Tally extra" again, on another device)', put.status === 200)
      const home2 = c2Home(stub.url); homes.push(home2)
      L = await c2Launch(home2, stub.url, logs); app = L.app; win = L.win
      await settle(app, win)
      check('fresh home, Tally absent: asked, installed nothing, said nothing', (apiCalls(await calls(app))).some((c) => c.includes('/api/market/subscriptions')) && !(await installedHere(win)).some((s) => s.startsWith('market-')) && await win.evaluate(() => globalThis.__c2notes.length) === 0)
      await win.evaluate((id) => window.tangu.marketInstall(id), C2.tally)
      await close()
      L = await c2Launch(home2, stub.url, logs); app = L.app; win = L.win
      const notes = () => win.evaluate(() => globalThis.__c2notes.length)
      const restored = await waitUntil(async () => (await installedHere(win)).includes(`market-${C2.extra}`) && await notes() > 0, 60_000)
      await win.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-c2-11-restored.png`) })
      await win.waitForTimeout(3000)
      check('Tally present at the next start: "Tally extra" restored, one summary', restored && await notes() === 1, `summaries ${await notes()}: ${JSON.stringify(await win.evaluate(() => globalThis.__c2notes))}`)
      check('restored add-on runs', await waitUntil(async () => ((await c2State(win)).extraUp || 0) >= 1, 30_000))
      await settle(app, win)
      const rounds = apiCalls(await calls(app)).filter((c) => c.includes('/api/market/subscriptions'))
      check('one round at startup (no retry loop)', rounds.length === 1, rounds.join(' | '))
    }
    console.log('cancelled requests to forsion.net', JSON.stringify(app ? await app.evaluate(() => globalThis.addonsBlocked) : []))
    check('no page errors', errors.length === 0, errors.join(' | '))
  } catch (e) {
    failed++
    console.error('FAIL ', e?.stack || e)
    console.error(logs.slice(-30).join(''))
    if (sp) await sp.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-c2-FAIL.png`) }).catch(() => {})
  } finally {
    await close()
    await stub.close?.()
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  if (failed) console.log('temp homes kept:', homes.join(' '))
  else for (const h of homes) for (const d of [h, `${h}-workspace`]) fs.rmSync(d, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

const runC1 = async () => {
  fs.mkdirSync(OUT, { recursive: true })
  const features = (await (await fetch(`${SERVER}/api/features`)).json()).market_addons === true
  if (features === OFF) throw new Error(OFF ? 'the switch must be off for --off' : 'the switch must be on (or pass --off)')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-market-addons-'))
  if (process.env.ADDONS_EXTEND) fs.cpSync(process.env.ADDONS_EXTEND, path.join(home, 'plugins', 'forsion-extend'), { recursive: true })
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ cloudUrl: SERVER, token: TOKENS.lin.token }))
  const stub = await startStubEngine({ models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const logs = []
  const app = await electron.launch({
    args: [`--user-data-dir=${path.join(home, 'userdata')}`, `--lang=${LANG === 'en' ? 'en-US' : 'zh-CN'}`, APP],
    cwd: APP,
    env: { ...process.env, TANGU_HOME: home, TANGU_CLOUD_URL: SERVER, TANGU_BACKEND_URL: stub.url, TANGU_HARNESS_QUIET: '1' },
    timeout: 90_000,
  })
  for (const s of [app.process().stdout, app.process().stderr]) s?.on('data', (d) => logs.push(String(d)))
  const tag = `${LANG}-${MODE}${SKIN ? `-${SKIN}` : ''}`
  try {
    // Never reach production: cancel *.forsion.net (renderer and main-process fetch); list cloud calls; optionally fail one add-ons read.
    await app.evaluate(({ session }) => {
      globalThis.addonsBlocked = []; globalThis.addonsCalls = []; globalThis.addonsFail = false
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*.forsion.net/*', '*://forsion.net/*'] }, (d, cb) => { globalThis.addonsBlocked.push(d.url); cb({ cancel: true }) })
      const f = globalThis.fetch
      globalThis.fetch = (u, o) => {
        const url = String(u?.url || u)
        let host = ''
        try { host = new URL(url).hostname } catch { /* relative */ }
        if (/(^|\.)forsion\.net$/.test(host)) { globalThis.addonsBlocked.push(url); return Promise.reject(new Error('blocked by the check')) }
        if (globalThis.addonsFail && /\/api\/market\/items\/[^/]+\/addons/.test(url)) { globalThis.addonsCalls.push(`GET ${new URL(url).pathname} 503*`); return Promise.resolve(new Response('{"detail":"injected"}', { status: 503, headers: { 'Content-Type': 'application/json' } })) }
        const p = f(u, o)
        p.then((r) => { try { const x = new URL(url); globalThis.addonsCalls.push(`${String(o?.method || 'GET').toUpperCase()} ${x.pathname}${x.search} ${r.status}`) } catch { /* not a URL */ } }, () => {})
        return p
      }
    })
    const win = await app.firstWindow({ timeout: 120_000 })
    await win.waitForSelector('#root', { timeout: 30_000 })
    check('onboarding skipped', await skipOnboarding(win))
    await app.evaluate(({ nativeTheme }, m) => { nativeTheme.themeSource = m }, MODE)
    await win.evaluate(([m, skin]) => { localStorage.setItem('forsion_theme_pref', m); if (skin) localStorage.setItem('forsion_theme_skin', skin) }, [MODE, SKIN])

    let sp = null
    const open = async (itemId, name) => {
      // Leave the current detail page first, so the same plugin opened again is a fresh page (tab back to overview).
      if (sp && await sp.locator('.mk-detail-back').count()) { await sp.locator('.mk-detail-back').click(); await sp.locator('.mk-detail').waitFor({ state: 'detached', timeout: 10_000 }) }
      await win.evaluate((id) => window.tangu.openFloatingPanel({ id: 'market', title: 'Market', builtin: 'market', params: { itemId: id, nonce: Date.now() } }), itemId)
      let shown = false
      for (let i = 0; i < 120 && !shown; i++) {
        for (const w of app.windows()) {
          if (!w.url().includes('window=floating')) continue
          const h = await w.locator('.mk-detail h2').first().innerText({ timeout: 200 }).catch(() => '')
          if (h.trim() === name) { sp = w; shown = true; break }
        }
        if (!shown) await win.waitForTimeout(250)
      }
      if (!shown) throw new Error(`the store window never showed the detail page of ${name}`)
      await sp.emulateMedia({ colorScheme: MODE })
      if (SKIN) await sp.evaluate((s) => { document.documentElement.dataset.skin = s }, SKIN)
      await sp.waitForTimeout(600)
    }
    const resize = async (w, h) => {
      await app.evaluate(({ BrowserWindow }, [url, w, h]) => { BrowserWindow.getAllWindows().find((x) => x.webContents.getURL() === url)?.setContentSize(w, h) }, [sp.url(), w, h])
      await sp.setViewportSize({ width: w, height: h }).catch(() => {})
      await sp.waitForTimeout(400)
    }
    const shot = async (name, target) => {
      if (target) await target.first().scrollIntoViewIfNeeded().catch(() => {})
      await sp.waitForTimeout(300)
      const f = path.join(OUT, `${tag}-${name}.png`)
      await sp.screenshot({ path: f })
      // overflowing: content wider than its box, or anything in the tab poking out past the window's right edge
      const wide = await sp.evaluate(() => { const vw = document.documentElement.clientWidth; return [...document.querySelectorAll('.mk-addons, .mk-addons *')].filter((e) => (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'visible') || e.getBoundingClientRect().right > vw + 1).length })
      console.log('shot', f, wide ? `overflow in ${wide} element(s)` : '')
      return wide
    }
    const errors = []
    const tabBtn = () => sp.locator('[data-market-detail-tab="addons"]')

    const normHtml = (html) => html.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>').replace(/\b\d{4}[/-]\d{1,2}[/-]\d{1,2}[^<]*/g, '<date>').replace(/></g, '>\n<')
    if (OFF) {
      // C2: Store › Installed first, in a fresh session (nothing has asked /features yet) — the subscribed list must not show
      await win.evaluate(() => window.tangu.openFloatingPanel({ id: 'market', title: 'Market', builtin: 'market', params: { nonce: Date.now() } }))
      for (let i = 0; i < 120 && !sp; i++) {
        for (const w of app.windows()) if (w.url().includes('window=floating') && await w.locator('.mk-body').count().catch(() => 0)) { sp = w; break }
        if (!sp) await win.waitForTimeout(250)
      }
      if (!sp) throw new Error('the store window never opened')
      await sp.emulateMedia({ colorScheme: MODE })
      await sp.locator('.settings-nav-group button', { hasText: LANG === 'en' ? 'Installed' : '已安装' }).first().click()
      await sp.waitForTimeout(2500)
      check('switch off: Store › Installed has no subscribed list', await sp.locator('[data-market-subscriptions]').count() === 0)
      fs.writeFileSync(path.join(OUT, `${tag}-off-installed.html`), normHtml(await sp.locator('.mk-body').evaluate((el) => el.innerHTML)))
      fs.writeFileSync(path.join(OUT, `${tag}-off-calls-installed.txt`), (await app.evaluate(() => globalThis.addonsCalls)).filter((c) => c.includes('/api/')).map((c) => c.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')).join('\n') + '\n')
      sp = null
    }
    await open(IDS.flashcards, 'Flashcards')
    sp.on('pageerror', (e) => errors.push(String(e?.message || e)))
    await resize(1280, 900)

    if (OFF) {
      check('switch off: no Add-ons tab', await tabBtn().count() === 0)
      const tabs = await sp.locator('[data-market-detail-tab]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-detail-tab')))
      console.log('tabs', JSON.stringify(tabs))
      const dom = await sp.locator('.mk-detail').evaluate((el) => el.innerHTML)
      const norm = dom.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>').replace(/></g, '>\n<')
      fs.writeFileSync(path.join(OUT, `${tag}-off-detail.html`), norm)
      for (const t of ['comments', 'versions']) {
        await sp.locator(`[data-market-detail-tab="${t}"]`).click(); await sp.waitForTimeout(900)
        fs.writeFileSync(path.join(OUT, `${tag}-off-${t}.html`), (await sp.locator('.mk-detail-main').evaluate((el) => el.innerHTML)).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>').replace(/\b\d{4}[/-]\d{1,2}[/-]\d{1,2}[^<]*/g, '<date>').replace(/></g, '>\n<'))
      }
      await shot('off-detail')
      // C2: an add-on's own page keeps the plain install button (no Subscribe)
      await open(IDS.cloze, 'Cloze cards')
      await sp.waitForTimeout(1500)
      check('switch off: an add-on\'s own page has no Subscribe', await sp.locator('[data-addon-subscribe], [data-addon-own]').count() === 0)
      fs.writeFileSync(path.join(OUT, `${tag}-off-addon-page.html`), normHtml(await sp.locator('.mk-detail').evaluate((el) => el.innerHTML)))
      const calls = (await app.evaluate(() => globalThis.addonsCalls)).filter((c) => c.includes('/api/')).map((c) => c.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>'))
      fs.writeFileSync(path.join(OUT, `${tag}-off-calls.txt`), calls.join('\n') + '\n')
      check('switch off: no add-ons request', !calls.some((c) => c.includes('/addons')), calls.filter((c) => c.includes('/addons')).join(' '))
    } else {
      await tabBtn().waitFor({ timeout: 15_000 })
      check('the tab is labelled', (await tabBtn().innerText()).trim() === T.tab)
      await tabBtn().click()
      const sec = sp.locator('[data-market-addons]')
      await sec.locator('[data-market-addon]').first().waitFor({ timeout: 15_000 })
      const rows = () => sec.locator('[data-market-addon]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-addon')))
      const first = await rows()
      check('Flashcards: its listed add-ons (hidden ones are not)', first.length === 4 && !first.includes(IDS.themes), JSON.stringify(first))
      const rowText = (id) => sec.locator(`[data-market-addon="${id}"]`).innerText()
      check('pinned + built in (same release) on Cloze cards', (await rowText(IDS.cloze)).includes(T.pinned) && (await sec.locator(`[data-market-addon="${IDS.cloze}"] [data-addon-mark="absorbed"]`).getAttribute('data-absorbed-match')) === 'same' && (await rowText(IDS.cloze)).includes(T.built))
      check('recommended + built in (cannot tell which release) on Anki import', (await rowText(IDS.anki)).includes(T.rec) && (await sec.locator(`[data-market-addon="${IDS.anki}"] [data-addon-mark="absorbed"]`).getAttribute('data-absorbed-match')) === 'unknown')
      check('by the author on Flashcards stats', (await rowText(IDS.stats)).includes(T.by))
      if (LANG === 'en') check('English: no Chinese in the tab', !CJK.test(await sec.innerText()), (await sec.innerText()).match(CJK)?.[0])
      await shot('1-flashcards', sec)
      // kinds
      const chips = await sec.locator('[data-addons-kind]').evaluateAll((els) => els.map((e) => e.getAttribute('data-addons-kind')))
      check('kind chips: all / feature / adapter', JSON.stringify(chips) === JSON.stringify(['all', 'feature', 'adapter']), JSON.stringify(chips))
      await sec.locator('[data-addons-kind="adapter"]').click(); await sp.waitForTimeout(700)
      check('adapter chip: only the adapter add-on', JSON.stringify(await rows()) === JSON.stringify([IDS.bridge]), JSON.stringify(await rows()))
      await shot('2-kind-adapter', sec)
      await sec.locator('[data-addons-kind="all"]').click(); await sp.waitForTimeout(700)
      // sort
      await sec.locator('[data-addons-sort] select').selectOption('subscribers'); await sp.waitForTimeout(700)
      const bySubs = await rows()
      check('sort by subscribers puts the most subscribed first', bySubs[0] === IDS.cloze, JSON.stringify(bySubs))
      await shot('3-sort-subscribers', sec)
      // open an add-on's own page
      await sec.locator(`[data-market-addon="${IDS.anki}"] .mk-addon-name`).click()
      await sp.locator('.mk-detail h2', { hasText: 'Anki import' }).waitFor({ timeout: 15_000 })
      check('a row opens that add-on\'s page; an add-on has no Add-ons tab', await tabBtn().count() === 0)
      // paging (Reader)
      if (C1.readerAddons) {
        await open(IDS.reader, 'Reader'); await tabBtn().click()
        await sec.locator('[data-market-addon]').first().waitFor()
        check('Reader: 20 rows, then load more', (await rows()).length === 20 && T.more.test((await sec.locator('[data-addons-more]').innerText()).trim()))
        await shot('4-reader-more', sec.locator('[data-addons-more]'))
        await sec.locator('[data-addons-more]').click(); await sp.waitForTimeout(900)
        check('load more: all 23, no repeats', (await rows()).length === 23 && new Set(await rows()).size === 23)
      }
      // empty
      if (C1.outline) {
        await open(C1.outline, 'Outline view'); await tabBtn().click()
        await sec.locator('[data-addons-empty]').waitFor()
        check('no add-ons: empty state', (await sec.locator('[data-addons-empty]').innerText()).trim() === T.empty)
        await shot('5-empty', sec)
      }
      // failed load + retry
      await app.evaluate(() => { globalThis.addonsFail = true })
      await open(IDS.flashcards, 'Flashcards'); await tabBtn().click()
      await sec.locator('[role="alert"]').waitFor()
      check('a failed load says so, with a retry', (await sec.locator('[role="alert"]').innerText()).includes(T.fail))
      await shot('6-failed', sec)
      await app.evaluate(() => { globalThis.addonsFail = false })
      await sec.locator('[role="alert"] button').click()
      await sec.locator('[data-market-addon]').first().waitFor()
      check('retry loads the list', (await rows()).length === 4 && await sec.locator('[role="alert"]').count() === 0)
      // closed
      await api('lin', 'PATCH', `/market/mine/${IDS.flashcards}/addons`, { closed: true })
      try {
        await open(IDS.flashcards, 'Flashcards'); await tabBtn().click()
        await sec.locator('[data-addons-closed]').waitFor()
        check('closed by the author: a note, no rows', (await sec.locator('[data-addons-closed]').innerText()).includes(T.closed) && await sec.locator('[data-market-addon]').count() === 0)
        await shot('7-closed', sec)
      } finally { await api('lin', 'PATCH', `/market/mine/${IDS.flashcards}/addons`, { closed: false }) }
      // narrow: the store window itself at phone width (the desktop renderer, not the phone shell)
      await resize(390, 844)
      await open(IDS.flashcards, 'Flashcards'); await tabBtn().click(); await sec.locator('[data-market-addon]').first().waitFor()
      const width = await sp.evaluate(() => document.documentElement.clientWidth)
      const over = await shot('8-narrow', sec)
      check('narrow (390): the window really is narrow and nothing in the tab overflows sideways', width <= 400 && over === 0, `width ${width}, overflowing ${over}`)
      check('narrow (390): the sort stays (the Store hides its own sort pill there)', await sec.locator('[data-addons-sort]').isVisible())
      await resize(1280, 900)
    }
    const blocked = await app.evaluate(() => globalThis.addonsBlocked)
    console.log('cancelled requests to forsion.net', JSON.stringify(blocked))
    check('no page errors', errors.length === 0, errors.join(' | '))
  } catch (e) {
    failed++
    console.error('FAIL ', e?.stack || e)
    console.error(logs.slice(-30).join(''))
    if (sp) await sp.screenshot({ path: path.join(OUT, `${tag}-FAIL.png`) }).catch(() => {})
  } finally {
    await app.close().catch(() => {})
    await stub.close?.()
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  // the temp home holds a sign-in for the test server: keep it only when something failed (for a look), with its path
  if (failed) console.log('temp home kept:', home)
  else for (const d of [home, `${home}-workspace`]) fs.rmSync(d, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

if (C2_MODE) void runC2()
else void runC1()
