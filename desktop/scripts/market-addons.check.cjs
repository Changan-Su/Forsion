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
 * --collections-shots --compact: check both dialog action rows in a 720 × 520 Store window.
 * --release-stuck: G6 — keep the current copy from Settings after an interrupted swap. Uses the B1 fixtures.
 * --reinstall: B1 — a locally adapted Store add-on reinstalled at the same version (kept, clean, "Undo reinstall"); see its section.
 * --data-access: C3 — may a Store add-on read its original's saved data: the card's row, Settings, an adapter, another device; see its section.
 * --grants: the review fixes on that choice and on collection subscriptions (unreadable / unwritable choices, restore,
 * a choice that did not reach the account, an unreadable skip-list bit); see its section.
 * --keep-failed: G-ui ⑦ — a reinstall the main process refuses in English: the toast says it in the UI language; see its section.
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
const COMPACT = flag('compact')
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
    globalThis.addonsWrites = [] // C6b: every write's body as sent (and the one click's answer), to tell what the server was asked
    globalThis.addonsInject = [] // --grants: { method, path, status, left } answers a matching request with that status, unsent (left -1 = until removed)
    const fixtureOrigin = new URL(server).origin
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*.forsion.net/*', '*://forsion.net/*'] }, (d, cb) => { globalThis.addonsBlocked.push(d.url); cb({ cancel: true }) })
    session.defaultSession.webRequest.onCompleted({ urls: [`${server}/*`] }, (d) => { try { const x = new URL(d.url); globalThis.addonsCalls.push(`R ${d.method} ${x.pathname}${x.search} ${d.statusCode}`) } catch { /* */ } })
    const f = globalThis.fetch
    globalThis.fetch = (u, o) => {
      const url = String(u?.url || u)
      let target
      try { target = new URL(url) } catch { /* relative */ }
      const host = target?.hostname || ''
      if (/(^|\.)forsion\.net$/.test(host)) { globalThis.addonsBlocked.push(url); return Promise.reject(new Error('blocked by the check')) }
      const m0 = String(o?.method || 'GET').toUpperCase()
      const inj = target?.origin === fixtureOrigin &&
        globalThis.addonsInject.find((x) => x.left !== 0 && x.method === m0 && x.path === target.pathname)
      if (inj) {
        if (inj.left > 0) inj.left--
        globalThis.addonsCalls.push(`${m0} ${target.pathname} ${inj.status}*`)
        return Promise.resolve(new Response('{"detail":"injected"}', { status: inj.status, headers: { 'Content-Type': 'application/json' } }))
      }
      const p = f(u, o)
      p.then((r) => { try { const x = new URL(url); globalThis.addonsCalls.push(`${String(o?.method || 'GET').toUpperCase()} ${x.pathname}${x.search} ${r.status}`) } catch { /* not a URL */ } }, () => {})
      const method = String(o?.method || 'GET').toUpperCase()
      if (method !== 'GET' && url.startsWith(server)) {
        const w = { method, path: new URL(url).pathname, body: typeof o?.body === 'string' ? o.body : o?.body == null ? null : '[not a string]', status: null, answer: null }
        globalThis.addonsWrites.push(w)
        p.then((r) => { w.status = r.status; if (/\/market\/collections\/[^/]+\/subscribe$/.test(w.path)) r.clone().json().then((j) => { w.answer = j }, () => {}) }, () => {})
      }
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
async function baseReview(dialog, baseId) {
  const review = dialog.locator(`.mk-mode-review[data-market-code-confirm="${baseId}"]`)
  await review.locator(`[data-market-permission-note="${baseId}"]`).waitFor({ timeout: 20_000 })
  const install = review.locator('[data-store-source-install]')
  await install.click({ trial: true, timeout: 5000 })
  check('the dialog shows the current plugin permission warning once', await dialog.locator('[data-market-permission-note]:visible').count() === 1)
  check('the code confirmation owns focus and fits the subscription dialog', await review.evaluate((card) => {
    const box = card.closest('[role="dialog"]')
    return card.contains(document.activeElement) && box.scrollWidth <= box.clientWidth + 1
      && [...card.querySelectorAll('button')].every((button) => {
        const r = button.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
      })
  }))
  return { install, cancel: review.locator('.mk-src-acts button:not([data-store-source-install])') }
}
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
      // "Plugin add-ons" off on this device: the rows can be looked at; the card says to turn the switch on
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
      check('startup: the restore asked for the subscriptions (signed in, switch on)',
        boot.some((c) => /^(?:R )?GET \/api\/market\/subscriptions(?:\?review=v1)? 200$/.test(c)), boot.join(' | '))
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
      const tallyReview = await baseReview(sp.locator(`[data-addon-confirm="${C2.extra}"]`), C2.tally)
      await tallyReview.install.click()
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
      check('its own page: Subscribed', await waitUntil(async () => (await sp.locator('.mk-detail-actions [data-addon-subscribe]').getAttribute('data-addon-subscribe')) === 'on', 15_000))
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

// ───────────────────────── C6: collections, touches, content add-ons, "N add-ons" (--collections / --collections-shots) ─────────────────────────
// Needs ids-c6.json (seed-c6.mjs) on a fresh seed. Signed in as lin; part two signs in as mori (Ledger's author).
//   --collections        "N add-ons" on the Ledger card → lands on the Add-ons tab; touches / content facts on the rows; the
//                        collection (a taken-down entry greyed); subscribe to all (Ledger installed first; content / own /
//                        too new / taken down skipped and not left subscribed); Store › Installed: the collection, then
//                        "1 new" after kai adds one → subscribe to it; a new collection of lin's → review → approved →
//                        mori sees it; lin edits its text (in review again); mori reports the starter collection.
//                        C6b (server S9, told by /market/mine `collectionSubscriptions`): the one click carries the skip list
//                        and nothing is taken off afterwards (an older server: no skip list, taken off one by one, as above);
//                        then a second fresh home (another device): S9 lists the account's collection with "1 new" → "Not now"
//                        → 0 (screen and server), "Review" sends the whole seen list, unsubscribing from the collection keeps
//                        every add-on subscription; an older server lists nothing there. Write bodies come from the main-process
//                        fetch log (globalThis.addonsWrites). --expect-server=s9|old fails a run on the other kind of server.
//   --collections-shots  screenshots only (card, rows, collections, a collection, the confirm card, the editor): --dark / --lang=en / --narrow
const C6_MODE = flag('collections') ? 'flow' : flag('collections-shots') ? 'shots' : ''
const C6 = C6_MODE && fs.existsSync(path.join(FIX, 'ids-c6.json')) ? read('ids-c6.json') : {}
let S9 = false
const S6 = LANG === 'en'
  ? { plugins: 'Plugins', count: '8 add-ons', cmd: 'Changes how 1 command looks', code: 'Has code', files: '2 files · ', down: 'Taken down', go: 'Subscribe to 4', noNew: 'Nothing new', oneNew: '1 new', pending: 'until it is approved only you can see it', textPending: 'Your new name or description is in review', reported: 'Report sent', unreadable: 'could not read "Ledger aux" from the Store; try again later', noFit: 'cannot be installed', placeFiles: 'Subscribe and place 2 files', mine: 'Skipped: you made it', version: 'Skipped: needs a newer Forsion' }
  : { plugins: '插件', count: '8 个拓展', cmd: '改了 1 条命令的样子', code: '带代码', files: '2 个文件 · ', down: '已下架', go: '订阅 4 个', noNew: '没有新增', oneNew: '新增了 1 个', pending: '过审前只有你看得到', textPending: '改过的名称或说明在审核中', reported: '举报已提交', unreadable: '读不到「Ledger aux」的信息，稍后再试', noFit: '装不了', placeFiles: '订阅并放 2 个文件', mine: '跳过：你自己做的', version: '跳过：要更新的 Forsion' }
async function c6Shot(sp, name) {
  await sp.waitForTimeout(350)
  const f = path.join(OUT, `${LANG}-${MODE}${COMPACT ? '-compact' : NARROW ? '-narrow' : ''}-c6-${name}.png`)
  await sp.screenshot({ path: f })
  if (name === '4-confirm' || name === '5-editor') {
    const dialog = sp.locator('.mk-coll-confirm, .mk-coll-editor')
    const visible = await dialog.evaluate((el) => {
      const inside = (node) => {
        const r = node?.getBoundingClientRect()
        return !!r && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
      }
      const buttons = [...el.querySelectorAll('.dialog-actions button')]
      const content = el.querySelector('.mk-coll-form-scroll, .mk-coll-form, .un-list')
      const footer = el.querySelector('.mk-coll-ed-hint, .dialog-actions')
      const names = [...el.querySelectorAll('.dialog-title, .mk-coll-pick-name, .un-tx')]
      const fits = (node) => node.scrollWidth <= node.clientWidth + 1
      const reachable = (button) => {
        const r = button.getBoundingClientRect()
        return inside(button) && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }
      return [el, content, ...names].every(fits) &&
        inside(el.querySelector('.dialog-title')) && inside(content) &&
        content.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top &&
        buttons.length === 2 && buttons.every(reachable)
    })
    check(`${name}: readable content and reachable actions`, visible)
    if (COMPACT) {
      // Stress unbroken identifiers without mutating the shared Store fixture.
      const wrap = await dialog.evaluate((el) => {
        const labels = [...el.querySelectorAll('.mk-coll-confirm .dialog-title, .un-tx, .mk-coll-pick-name')]
        const probe = document.createTextNode('W'.repeat(64))
        try {
          return labels.every((label) => {
            label.append(probe)
            return label.scrollWidth <= label.clientWidth + 1
          })
        } finally { probe.remove() }
      })
      check(`${name}: unbroken names wrap`, wrap)
      await dialog.locator('.dialog-actions button[data-primary]').click({ trial: true, timeout: 5000 })
    }
  }
  const wide = await sp.evaluate(() => { const vw = document.documentElement.clientWidth; return [...document.querySelectorAll('.mk-addons *, .mk-subs *, .mk-addon-confirm *, .mk-coll-editor *, .mk-card *')].filter((e) => e.getBoundingClientRect().right > vw + 1).length })
  console.log('shot', f, wide ? `overflow in ${wide} element(s)` : '')
  return wide
}
/** The Store's plugin list with the Ledger card on it. */
async function ledgerCard(app, win) {
  const sp = await c2Store(app, win, {}, async (w) => await w.locator('.mk-body').count() > 0 && await w.locator('.mk-detail').count() === 0)
  await sp.locator('.settings-nav-group button', { hasText: S6.plugins }).first().click()
  const card = sp.locator('.mk-card', { has: sp.locator('.mk-card-title', { hasText: /^Ledger$/ }) }).first()
  await card.waitFor({ timeout: 20_000 })
  await card.scrollIntoViewIfNeeded()
  return { sp, card }
}
async function collectionsView(sp) {
  await sp.locator('[data-addons-view-pick="collections"]').click()
  await sp.locator('[data-market-collections]').waitFor({ timeout: 15_000 })
}
async function openCollection(sp, id) {
  await sp.locator(`[data-collection-open="${id}"]`).waitFor({ timeout: 15_000 })
  await sp.locator(`[data-collection-open="${id}"]`).click()
  await sp.locator(`[data-collection-view="${id}"] [data-collection-entries], [data-collection-view="${id}"] .mk-coll-head`).first().waitFor({ timeout: 15_000 })
}
const linSubs = async () => ((await api('lin', 'GET', '/market/subscriptions')).json?.items || []).map((x) => x.itemId)
// C6b (server S9): what the desktop asked the server, from the main-process fetch log
const writes = (app) => app.evaluate(() => (globalThis.addonsWrites || []).map((w) => ({ ...w })))
const bodyOf = (w) => { try { return JSON.parse(w.body || 'null') } catch { return w.body } }
const nameOf6 = (id) => Object.entries(C6).find(([, v]) => v === id)?.[0] ?? id
const linCollections = async () => (await api('lin', 'GET', '/market/subscriptions/collections')).json?.items || null

async function runC6() {
  fs.mkdirSync(OUT, { recursive: true })
  if ((await (await fetch(`${SERVER}/api/features`)).json()).market_addons !== true) throw new Error('the server switch must be on')
  if (!C6.ledger) throw new Error('ids-c6.json missing: run seed-c6.mjs')
  // C6b: which server this is (S9 = /market/mine says `collectionSubscriptions: true`); the desktop must follow it
  S9 = (await api('lin', 'GET', '/market/mine')).json?.collectionSubscriptions === true
  console.log(`server: ${S9 ? 'S9 (takes a skip list, lists the account\'s collections)' : 'older (no S9 bit): the old way'}`)
  // --expect-server=s9|old: a run meant for one kind never passes quietly on the other
  if (arg('expect-server') && arg('expect-server') !== (S9 ? 's9' : 'old')) throw new Error(`--expect-server=${arg('expect-server')} but the server is ${S9 ? 's9' : 'old'}`)
  const stub = await startStubEngine({ models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const homes = []
  const logs = []
  let app = null, sp = null
  const close = async () => { if (app) await app.close().catch(() => {}); app = null; sp = null }
  const errors = []
  const watch = (w) => w.on('pageerror', (e) => errors.push(String(e?.message || e)))
  try {
    if (C6_MODE === 'shots') {
      const home = c2Home(stub.url); homes.push(home)
      const L = await c2Launch(home, stub.url, logs); app = L.app
      await settle(app, L.win)
      let got = await ledgerCard(app, L.win); sp = got.sp; watch(sp)
      await c2Resize(app, sp, COMPACT ? 720 : NARROW ? 390 : 1280, COMPACT ? 520 : NARROW ? 844 : 900)
      got = await ledgerCard(app, L.win); sp = got.sp
      check('card: "N add-ons" fits', await c6Shot(sp, '0-card') === 0)
      await got.card.locator('[data-addon-count]').click()
      await sp.locator('[data-market-addon]').first().waitFor({ timeout: 20_000 })
      await sp.locator(`[data-market-addon="${C6.labels}"] details summary`).click().catch(() => {})
      check('rows with touches: nothing sticks out sideways', await c6Shot(sp, '1-rows') === 0)
      await collectionsView(sp)
      check('collections: nothing sticks out sideways', await c6Shot(sp, '2-collections') === 0)
      await openCollection(sp, C6.collection)
      check('a collection: nothing sticks out sideways', await c6Shot(sp, '3-collection') === 0)
      await sp.locator(`[data-collection-subscribe="${C6.collection}"]`).click()
      await sp.locator('[data-collection-confirm]').waitFor()
      await waitUntil(async () => await sp.locator('[data-collection-confirm-base="checking"]').count() === 0 && await sp.locator('[data-collection-confirm-go]').getAttribute('data-collection-confirm-go') !== null, 15_000)
      check('the confirm card: nothing sticks out sideways', await c6Shot(sp, '4-confirm') === 0)
      await sp.locator('.mk-coll-confirm .dialog-actions button:not([data-primary])').click()
      await sp.locator('[data-collection-back]').click()
      await sp.locator('[data-collection-new]').click()
      await sp.locator('[data-collection-editor]').waitFor()
      await sp.locator('[data-collection-field="name"]').fill(LANG === 'en' ? 'My ledger set' : '我的记账组合')
      await sp.locator(`[data-collection-add="${C6.labels}"]`).click()
      await sp.locator(`[data-collection-add="${C6.log}"]`).click()
      check('the editor: nothing sticks out sideways', await c6Shot(sp, '5-editor') === 0)
      await sp.locator('.mk-coll-editor .dialog-actions button:not([data-primary])').click()
      if (LANG === 'en') check('English: no Chinese in the Add-ons tab', !CJK.test(await sp.locator('[data-market-collections]').innerText()))
    } else {
      // ── part one: lin ──
      const home = c2Home(stub.url); homes.push(home)
      const L = await c2Launch(home, stub.url, logs); app = L.app
      const win = L.win
      await settle(app, win)
      const got = await ledgerCard(app, win); sp = got.sp; watch(sp)
      await c2Resize(app, sp, 1280, 900)
      check('the Ledger card says "8 add-ons"', (await got.card.locator('[data-addon-count]').innerText()).trim() === S6.count)
      await c6Shot(sp, '0-card')
      await got.card.locator('[data-addon-count]').click()
      check('"N add-ons" lands on the Add-ons tab', await waitUntil(async () => (await sp.locator('[data-market-detail-tab="addons"]').getAttribute('aria-pressed')) === 'true' && await sp.locator('[data-market-addon]').count() > 0, 20_000))
      check('the detail header says "8 add-ons" too', (await sp.locator('.mk-detail-byline [data-addon-count]').innerText()).trim() === S6.count)
      const r = (k) => row(sp, C6[k])
      check('labels: changes 1 command, no code', (await r('labels').locator('[data-addon-touches]').getAttribute('data-addon-touches')) === 'commands' && (await r('labels').locator('details summary').innerText()).trim() === S6.cmd)
      await r('labels').locator('details summary').click()
      check('labels: the command it changes is named', await waitUntil(async () => (await r('labels').locator('details[open] code').textContent())?.trim() === 'ledger-add', 5000))
      check('plus: code + commands ("has code", never "changes nothing")', (await r('plus').locator('[data-addon-touches]').getAttribute('data-addon-touches')) === 'code+commands' && (await r('plus').locator('[data-addon-touch-code]').innerText()).includes(S6.code))
      check('log: code only', (await r('log').locator('[data-addon-touches]').getAttribute('data-addon-touches')) === 'code')
      // C7 turned this round: a content add-on is subscribed (its files placed into the vault) on the desktop, so its row has the button
      check('templates: content facts, no touches; a subscribe button (C7: content add-ons are placed on the desktop)', (await r('templates').locator('[data-addon-content-facts]').innerText()).startsWith(S6.files) && await r('templates').locator('[data-addon-touches]').count() === 0 && await r('templates').locator('[data-addon-subscribe]').count() === 1)
      check('row buttons are the quiet kind', (await r('plus').locator('[data-addon-subscribe]').getAttribute('class')).includes('ghost') && !(await r('plus').locator('[data-addon-subscribe]').getAttribute('class')).includes('primary'))
      await c6Shot(sp, '1-rows')
      await sp.locator('[data-addons-kind="content"]').click()
      check('the Content chip lists the content add-on only', await waitUntil(async () => JSON.stringify(await sp.locator('[data-market-addon]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-addon')))) === JSON.stringify([C6.templates]), 10_000))
      await sp.locator('[data-addons-kind="all"]').click()
      // collections
      await collectionsView(sp)
      check('the starter collection is listed', (await sp.locator(`[data-collection="${C6.collection}"]`).innerText()).includes('Ledger starter'))
      await c6Shot(sp, '2-collections')
      check('take "Ledger retired" down (admin)', (await api('admin', 'POST', `/admin/market/items/${C6.retired}/unlist`)).status < 300)
      await openCollection(sp, C6.collection)
      const entry = (k) => sp.locator(`[data-collection-entries] [data-market-addon="${C6[k]}"]`)
      check('a taken-down entry stays, greyed, and says so', await entry('retired').getAttribute('data-addon-dim') !== null && (await entry('retired').innerText()).includes(S6.down))
      // C6b: S9 sends what each entry touches beside its card, drawn as the Add-ons row (code: "has code", never
      // "changes nothing"); an older server sends nothing, so the entries draw none
      const touchOf = async (k) => (await entry(k).locator('[data-addon-touches]').count()) ? entry(k).locator('[data-addon-touches]').getAttribute('data-addon-touches') : null
      const entryTouches = {}
      for (const k of ['labels', 'plus', 'log', 'templates', 'retired']) entryTouches[k] = await touchOf(k)
      if (S9) check('S9: the entries say what they touch, as the Add-ons rows (plus: code + commands, log: code, labels: commands; content / taken down: none)',
        JSON.stringify(entryTouches) === JSON.stringify({ labels: 'commands', plus: 'code+commands', log: 'code', templates: null, retired: null }) && (await entry('plus').locator('[data-addon-touch-code]').innerText()).includes(S6.code), JSON.stringify(entryTouches))
      else check('older server: the entries draw no touches (nothing beside the card)', Object.values(entryTouches).every((v) => v === null), JSON.stringify(entryTouches))
      await c6Shot(sp, '3-collection')
      // subscribe to all
      await sp.locator(`[data-collection-subscribe="${C6.collection}"]`).click()
      await sp.locator('[data-collection-confirm]').waitFor()
      await waitUntil(async () => await sp.locator('[data-collection-confirm-base="checking"]').count() === 0 && (await sp.locator('[data-collection-confirm-go]').innerText()).trim() === S6.go, 20_000)
      const action = async (k) => sp.locator(`[data-collection-confirm-entry="${C6[k]}"]`).getAttribute('data-collection-confirm-action')
      const plan = {}
      for (const k of ['labels', 'plus', 'log', 'templates', 'future', 'mine', 'retired']) plan[k] = await action(k)
      // C7 turned this round: the content entry is placed into the open vault (was "skip:content")
      check('the card: Ledger first; labels / plus / log install; the content one placed (C7); own / too new / taken down skipped', await sp.locator('[data-collection-confirm-base="install"]').count() === 1
        && JSON.stringify(plan) === JSON.stringify({ labels: 'install', plus: 'install', log: 'install', templates: 'install', future: 'skip:version', mine: 'skip:mine', retired: 'skip:unavailable' }), JSON.stringify(plan))
      check('the card says why each is skipped; the content one says its files are placed', (await sp.locator(`[data-collection-confirm-entry="${C6.templates}"]`).innerText()).includes(S6.placeFiles) && (await sp.locator(`[data-collection-confirm-entry="${C6.mine}"]`).innerText()).includes(S6.mine) && (await sp.locator(`[data-collection-confirm-entry="${C6.future}"]`).innerText()).includes(S6.version))
      await c6Shot(sp, '4-confirm')
      const collectionDialog = sp.locator(`[data-collection-confirm="${C6.collection}"]`)
      const ledgerData = collectionDialog.locator('[data-addon-data-row] input[type="checkbox"]')
      await ledgerData.uncheck()
      await sp.locator('[data-collection-confirm-go]').click()
      const ledgerReview = await baseReview(collectionDialog, C6.ledger)
      await c6Shot(sp, '4-base-review')
      await ledgerReview.cancel.click()
      await collectionDialog.locator('[data-collection-confirm-go]:enabled').waitFor({ timeout: 10_000 })
      check('cancel Ledger: no install or subscription and the choice is still off',
        !(await installedHere(win)).includes(`market-${C6.ledger}`) && !await ledgerData.isChecked()
        && !(await writes(app)).some((w) => w.path === `/api/market/collections/${C6.collection}/subscribe`))
      await ledgerData.check()
      await collectionDialog.locator('[data-collection-confirm-go]').click()
      await (await baseReview(collectionDialog, C6.ledger)).install.click()
      check('ran: a result per entry, then "Done"', await waitUntil(async () => await sp.locator('[data-collection-confirm-done]').count() === 1, 120_000))
      const outcome = async (k) => sp.locator(`[data-collection-confirm-entry="${C6[k]}"]`).getAttribute('data-collection-confirm-outcome')
      check('labels / plus / log subscribed and installed; templates subscribed and placed (C7)', (await outcome('labels')) === 'installed' && (await outcome('plus')) === 'installed' && (await outcome('log')) === 'installed' && (await outcome('templates')) === 'installed', `${await outcome('labels')} ${await outcome('plus')} ${await outcome('log')} ${await outcome('templates')}`)
      await c6Shot(sp, '5-result')
      const slugs = await installedHere(win)
      check('installed through the Store: Ledger, then the three', ['ledger', 'labels', 'plus', 'log'].every((k) => slugs.includes(`market-${C6[k]}`)) && !['templates', 'future', 'mine', 'retired'].some((k) => slugs.includes(`market-${C6[k]}`)), JSON.stringify(slugs))
      // C6b: the server's S9 bit decides — with it the skip list goes with the one click (the server never writes the
      // skipped ones, nothing is taken off afterwards); without it no skip list (an older server would subscribe them
      // anyway), and the ones it subscribed are taken off one by one, as in C6
      const w1 = await writes(app)
      const oneClick = w1.filter((w) => w.method === 'POST' && w.path === `/api/market/collections/${C6.collection}/subscribe`)
      const sentSkip = oneClick.length === 1 ? bodyOf(oneClick[0])?.skip : 'no single one-click'
      const takenOff = w1.filter((w) => w.method === 'DELETE' && /^\/api\/market\/items\/[^/]+\/subscription$/.test(w.path)).map((w) => nameOf6(w.path.split('/')[4]))
      const said = Object.fromEntries((oneClick[0]?.answer?.items || []).map((x) => [nameOf6(x.addonId), x.result]))
      fs.writeFileSync(path.join(OUT, `c6b-${S9 ? 's9' : 'old'}-one-click.json`), JSON.stringify({ sent: oneClick.map(bodyOf), answer: oneClick[0]?.answer ?? null, takenOff }, null, 2))
      if (S9) {
        check('S9: the one click carried the skip list (future / mine / retired) and nothing was taken off afterwards', Array.isArray(sentSkip) && JSON.stringify(sentSkip.map(nameOf6).sort()) === JSON.stringify(['future', 'mine', 'retired']) && takenOff.length === 0, `skip=${JSON.stringify(Array.isArray(sentSkip) ? sentSkip.map(nameOf6) : sentSkip)} off=${JSON.stringify(takenOff)}`)
        check('S9: the server never subscribed the skipped ones (its answer: future / mine "skipped", retired "unavailable")', said.future === 'skipped' && said.mine === 'skipped' && said.retired === 'unavailable' && oneClick[0]?.answer?.skipped === 2 && Array.isArray(oneClick[0]?.answer?.skipIgnored), JSON.stringify(said))
      } else {
        check('older server: no skip list sent; what it subscribed of the skipped ones was taken off one by one', oneClick.length === 1 && bodyOf(oneClick[0]) === null
          && JSON.stringify(takenOff.sort()) === JSON.stringify(Object.keys(said).filter((k) => said[k] === 'subscribed' && ['future', 'mine', 'retired'].includes(k)).sort()) && takenOff.length > 0, `body=${oneClick[0]?.body} off=${JSON.stringify(takenOff)} said=${JSON.stringify(said)}`)
      }
      const subs = await linSubs()
      check('on the account: the three and templates (C7); the skipped ones are not left subscribed', ['labels', 'plus', 'log', 'templates'].every((k) => subs.includes(C6[k])) && !['future', 'mine', 'retired'].some((k) => subs.includes(C6[k])), JSON.stringify(subs.map((x) => Object.entries(C6).find(([, v]) => v === x)?.[0] ?? x)))
      check('the code add-ons run in the main window', await waitUntil(async () => { const st = await win.evaluate(() => ({ ...(globalThis.__c6 || {}) })); return (st.plusUp || 0) >= 1 && (st.logUp || 0) >= 1 }, 30_000), JSON.stringify(await win.evaluate(() => globalThis.__c6 || null)))
      const facts = await win.evaluate(async (ids) => (await window.amadeus.listPlugins()).filter((p) => ids.includes(p.dir || p.id)).map((p) => ({ dir: p.dir, packageId: p.packageId, extends: p.extends ?? null, overlay: !!p.overlay, blocked: p.blocked ?? null, blockedReason: p.blockedReason ?? null })), ['labels', 'plus', 'log'].map((k) => `market-${C6[k]}`))
      fs.writeFileSync(path.join(OUT, 'c6-install-facts.json'), JSON.stringify(facts, null, 2))
      console.log('installed add-ons as the host sees them', JSON.stringify(facts))
      await sp.locator('[data-collection-confirm-done]').click()
      // Store › Installed: the collection; then kai adds one → "1 new" → subscribe to it
      sp = await installedTab(app, win); watch(sp)
      await sp.locator(`[data-subscribed-collection="${C6.collection}"]`).waitFor({ timeout: 15_000 })
      check('Store › Installed lists the collection, nothing new', await waitUntil(async () => (await sp.locator(`[data-subscribed-collection="${C6.collection}"] .mk-subs-status`).innerText()).trim() === S6.noNew, 10_000))
      check(`the list comes from ${S9 ? 'the account (S9)' : 'this device (older server)'}`, (await sp.locator('[data-subscribed-collections]').getAttribute('data-subscribed-collections-from')) === (S9 ? 'account' : 'device'))
      const owner = (await api('kai', 'GET', `/market/collections/${C6.collection}`)).json
      const put = await api('kai', 'PUT', `/market/collections/${C6.collection}/items`, { items: [...owner.items.map((e) => ({ addonId: e.addonId })), { addonId: C6.late }], rev: owner.rev })
      check('kai adds "Ledger late" to the collection', put.status === 200, JSON.stringify(put.json))
      sp = await installedTab(app, win)
      check('Store › Installed: "1 new" on the collection, nothing installed on its own', await waitUntil(async () => (await sp.locator(`[data-subscribed-collection="${C6.collection}"]`).getAttribute('data-collection-new')) === '1', 15_000) && !(await installedHere(win)).includes(`market-${C6.late}`))
      await c6Shot(sp, '6-installed-new')
      if (!S9) { // S9: "Not now" and "Review" are walked on device two below (the account's list follows it there)
      await sp.locator(`[data-collection-look-new="${C6.collection}"]`).click()
      await sp.locator('[data-collection-confirm]').waitFor()
      await waitUntil(async () => (await sp.locator('[data-collection-confirm-go]').getAttribute('data-collection-confirm-go')) === '1', 15_000)
      check('the card lists only the new one', JSON.stringify(await sp.locator('[data-collection-confirm-entry]').evaluateAll((els) => els.map((e) => e.getAttribute('data-collection-confirm-entry')))) === JSON.stringify([C6.late]))
      await sp.locator('[data-collection-confirm-go]').click()
      await waitUntil(async () => await sp.locator('[data-collection-confirm-done]').count() === 1, 60_000)
      check('the new one subscribed (alone) and installed', (await linSubs()).includes(C6.late) && (await installedHere(win)).includes(`market-${C6.late}`))
      await sp.locator('[data-collection-confirm-done]').click()
      check('then nothing new', await waitUntil(async () => (await sp.locator(`[data-subscribed-collection="${C6.collection}"]`).getAttribute('data-collection-new')) === '0', 10_000))
      }
      // lin's own collection: create → in review → approved (admin) → another account sees it; then a text change → in review again
      sp = await detailOf(app, win, C6.ledger, 'Ledger')
      await sp.locator('[data-market-detail-tab="addons"]').click()
      await collectionsView(sp)
      await sp.locator('[data-collection-new]').click()
      await sp.locator('[data-collection-editor]').waitFor()
      await sp.locator('[data-collection-field="name"]').fill('Lin picks')
      await sp.locator('[data-collection-field="summary"]').fill('Two I use')
      await sp.locator(`[data-collection-add="${C6.labels}"]`).click()
      await sp.locator(`[data-collection-add="${C6.mine}"]`).click()
      await sp.locator(`[data-collection-up="${C6.mine}"]`).click()
      await c6Shot(sp, '7-editor')
      await sp.locator('[data-collection-save]').click()
      await sp.locator('[data-collection-view][data-collection-status="pending"]').waitFor({ timeout: 15_000 })
      const linPicks = await sp.locator('[data-collection-view]').getAttribute('data-collection-view')
      check('saved: in review, only lin sees it', (await sp.locator('[data-collection-own-note]').innerText()).includes(S6.pending) && JSON.stringify((await api('lin', 'GET', `/market/collections/${linPicks}`)).json?.items?.map((e) => e.addonId)) === JSON.stringify([C6.mine, C6.labels]) && (await api('mori', 'GET', `/market/collections/${linPicks}`)).status === 404)
      await c6Shot(sp, '8-pending')
      const adm = (await api('admin', 'GET', `/admin/market/collections/${linPicks}`)).json
      check('approved on the test bed\'s admin route', (await api('admin', 'POST', `/admin/market/collections/${linPicks}/review`, { action: 'approve', rev: adm.rev })).status === 200)
      check('another account (mori) now sees it under Ledger', ((await api('mori', 'GET', `/market/items/${C6.ledger}/collections`)).json?.items || []).some((c) => c.id === linPicks))
      await sp.locator('[data-collection-back]').click()
      await openCollection(sp, linPicks)
      await sp.locator(`[data-collection-edit="${linPicks}"]`).click()
      await sp.locator('[data-collection-editor]').waitFor()
      await sp.locator('[data-collection-field="summary"]').fill('Two I use every day')
      await sp.locator('[data-collection-save]').click()
      check('a text change on a public one: in review again, others still see the old text', await waitUntil(async () => (await sp.locator('[data-collection-own-note]').innerText().catch(() => '')).includes(S6.textPending), 15_000)
        && ((await api('mori', 'GET', `/market/collections/${linPicks}`)).json?.summary === 'Two I use'))
      await c6Shot(sp, '9-text-review')
      // An original whose Store page went away after its collection was opened: the card cannot read it. That is "try
      // again later" (not known), never "does not fit" / "cannot be installed"; and the entry is not counted as seen.
      if (C6.auxCollection) {
        sp = await detailOf(app, win, C6.aux, 'Ledger aux')
        await sp.locator('[data-market-detail-tab="addons"]').click()
        await collectionsView(sp)
        await openCollection(sp, C6.auxCollection)
        check('take "Ledger aux" down after its collection was opened (admin)', (await api('admin', 'POST', `/admin/market/items/${C6.aux}/unlist`)).status < 300)
        await sp.locator(`[data-collection-subscribe="${C6.auxCollection}"]`).click()
        await sp.locator('[data-collection-confirm]').waitFor()
        const ax = sp.locator(`[data-collection-confirm-entry="${C6.auxExtra}"]`)
        const said = async () => (await ax.innerText().catch(() => '')).replace(/\s+/g, ' ')
        check('an original that cannot be read: "try again later", not "cannot be installed"', await waitUntil(async () => (await ax.getAttribute('data-collection-confirm-action')) === 'skip:baseUnreadable' && (await said()).includes(S6.unreadable), 15_000)
          && !(await said()).includes(S6.noFit), `${await ax.getAttribute('data-collection-confirm-action')} | ${await said()}`)
        check('nothing to subscribe there yet', await sp.locator('[data-collection-confirm-go]').isDisabled())
        await c6Shot(sp, '11-unreadable')
        await sp.keyboard.press('Escape')
      }
      fs.writeFileSync(path.join(OUT, 'c6-ids.json'), JSON.stringify({ ...C6, linPicks }, null, 2))
      await close()
      // ── C6b, device two: lin on a fresh home (nothing remembered here). S9: the account's collection follows, with its
      // "1 new" (kai's "Ledger late"); "Not now" → 0 on the screen and on the server; then (the harness un-sees it again
      // over the API) "Review" subscribes it alone and marks it seen; unsubscribing from the collection
      // leaves every add-on subscription. An older server: no collection listed here (only device one remembers it). ──
      {
        const homeB = c2Home(stub.url); homes.push(homeB)
        const B = await c2Launch(homeB, stub.url, logs); app = B.app
        await settle(app, B.win)
        sp = await installedTab(app, B.win); watch(sp)
        await c2Resize(app, sp, 1280, 900)
        await sp.locator('[data-market-subscriptions]').first().waitFor({ timeout: 20_000 })
        const coll = () => sp.locator(`[data-subscribed-collection="${C6.collection}"]`)
        const serverNew = async () => (await linCollections())?.find((x) => x.collectionId === C6.collection)?.newItems?.length
        if (S9) {
          check('device two: the account\'s collection is listed (nothing remembered here) with "1 new"', await waitUntil(async () => (await coll().getAttribute('data-collection-new')) === '1', 20_000)
            && (await sp.locator('[data-subscribed-collections]').getAttribute('data-subscribed-collections-from')) === 'account' && (await coll().innerText()).includes(S6.oneNew))
          await c6Shot(sp, '12-device2-new')
          await sp.locator(`[data-collection-dismiss-new="${C6.collection}"]`).click()
          check('device two: "Not now" → 0 here and on the server (newItems)', await waitUntil(async () => (await coll().getAttribute('data-collection-new')) === '0', 10_000) && (await serverNew()) === 0)
          const now = ((await api('lin', 'GET', `/market/collections/${C6.collection}`)).json?.items || []).map((e) => e.addonId)
          const dismissPut = (await writes(app)).filter((w) => w.method === 'PUT' && w.path === `/api/market/collections/${C6.collection}/seen`).map(bodyOf)
          const caps = (await api('lin', 'GET', '/market/subscriptions/collections')).json?.caps
          const delta = Array.isArray(caps) && caps.includes('seen-delta')
          const expected = delta ? { add: [C6.late] } : { seen: now }
          check(delta ? '"Not now" adds only the new entry' : '"Not now" sends the whole seen list',
            JSON.stringify(dismissPut) === JSON.stringify([expected]), JSON.stringify(dismissPut))
          await c6Shot(sp, '13-device2-dismissed')
          // the harness un-sees "Ledger late" (as if it had just been added) to walk "Review" on this device
          check('(harness) un-see "Ledger late" over the API', (await api('lin', 'PUT', `/market/collections/${C6.collection}/seen`, { seen: now.filter((x) => x !== C6.late) })).status === 200)
          sp = await installedTab(app, B.win)
          await waitUntil(async () => (await coll().getAttribute('data-collection-new')) === '1', 15_000)
          await sp.locator(`[data-collection-look-new="${C6.collection}"]`).click()
          await sp.locator('[data-collection-confirm]').waitFor()
          await waitUntil(async () => (await sp.locator('[data-collection-confirm-go]').getAttribute('data-collection-confirm-go')) === '1' && await sp.locator('[data-collection-confirm-base="checking"]').count() === 0, 20_000)
          check('device two: "Review" lists only the new one', JSON.stringify(await sp.locator('[data-collection-confirm-entry]').evaluateAll((els) => els.map((e) => e.getAttribute('data-collection-confirm-entry')))) === JSON.stringify([C6.late]))
          await sp.locator('[data-collection-confirm-go]').click()
          const fromInstalled = await baseReview(sp.locator(`[data-collection-confirm="${C6.collection}"]`), C6.ledger)
          await c6Shot(sp, '13-device2-review')
          await fromInstalled.install.click()
          await waitUntil(async () => await sp.locator('[data-collection-confirm-done]').count() === 1, 120_000)
          const reviewPut = (await writes(app)).filter((w) => w.method === 'PUT' && w.path === `/api/market/collections/${C6.collection}/seen`).map(bodyOf).slice(dismissPut.length)
          check('device two: the new one subscribed alone, installed here and marked seen using ' + (delta ? 'add' : 'seen'), (await linSubs()).includes(C6.late) && (await installedHere(B.win)).includes(`market-${C6.late}`)
            && !(await writes(app)).some((w) => w.method === 'POST' && w.path.endsWith('/subscribe')) && JSON.stringify(reviewPut) === JSON.stringify([expected]), JSON.stringify(reviewPut))
          await sp.locator('[data-collection-confirm-done]').click()
          check('device two: then nothing new (here and on the server)', await waitUntil(async () => (await coll().getAttribute('data-collection-new')) === '0', 10_000) && (await serverNew()) === 0)
          // unsubscribe from the collection: its add-ons stay subscribed
          const before = (await linSubs()).sort()
          await sp.locator(`[data-collection-unsubscribe="${C6.collection}"]`).click()
          await sp.locator(`[data-collection-unsubscribe-confirm="${C6.collection}"]`).waitFor()
          await c6Shot(sp, '14-unsubscribe-confirm')
          await sp.locator(`[data-collection-unsubscribe-confirm="${C6.collection}"] .dialog-btn[data-primary]`).click()
          check('unsubscribed from the collection: gone from the list and from the account\'s collections', await waitUntil(async () => await coll().count() === 0, 10_000) && !((await linCollections()) || [{ collectionId: C6.collection }]).some((x) => x.collectionId === C6.collection))
          const after = (await linSubs()).sort()
          check('…and every add-on subscription stays (labels / plus / log / templates / late)', JSON.stringify(after) === JSON.stringify(before) && ['labels', 'plus', 'log', 'templates', 'late'].every((k) => after.includes(C6[k])), JSON.stringify(after.map(nameOf6)))
          check('only the collection was asked to go (no add-on unsubscribed)', !(await writes(app)).some((w) => w.method === 'DELETE' && w.path.startsWith('/api/market/items/')))
        } else {
          await sp.waitForTimeout(3000)
          check('older server: device two lists no subscribed collection (only device one remembers it), and never asks the S9 list', await sp.locator('[data-subscribed-collections]').count() === 0
            && !(await calls(app)).some((c) => c.includes('/market/subscriptions/collections')))
          await c6Shot(sp, '12-device2-old')
        }
        await close()
      }
      // ── part two: mori (Ledger's author) reports the starter collection, and sees lin's ──
      const home2 = c2Home(stub.url, { who: 'mori' }); homes.push(home2)
      const M = await c2Launch(home2, stub.url, logs); app = M.app
      await settle(app, M.win)
      sp = await detailOf(app, M.win, C6.ledger, 'Ledger'); watch(sp)
      await c2Resize(app, sp, 1280, 900)
      await sp.locator('[data-market-detail-tab="addons"]').click()
      await collectionsView(sp)
      check('mori sees lin\'s collection in the Store', await waitUntil(async () => await sp.locator(`[data-collection="${linPicks}"]`).count() === 1, 15_000))
      await openCollection(sp, C6.collection)
      check('the plugin\'s author gets the quiet report link', await waitUntil(async () => await sp.locator(`[data-collection-report="${C6.collection}"]`).count() === 1, 10_000))
      await sp.locator(`[data-collection-report="${C6.collection}"]`).click()
      await sp.locator('[data-collection-report-form] select').selectOption('misleading')
      await c6Shot(sp, '10-report')
      await sp.locator('[data-collection-report-form] button[type="submit"]').click()
      check('report sent', await waitUntil(async () => (await sp.locator('[data-collection-report-done]').innerText().catch(() => '')).includes(S6.reported), 10_000))
    }
    console.log('cancelled requests to forsion.net', JSON.stringify(app ? await app.evaluate(() => globalThis.addonsBlocked) : []))
    check('no page errors', errors.length === 0, errors.join(' | '))
  } catch (e) {
    failed++
    console.error('FAIL ', e?.stack || e)
    console.error(logs.slice(-30).join(''))
    if (sp) await sp.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-c6-FAIL.png`) }).catch(() => {})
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
      // C6: the Store's plugin list (cards would carry "N add-ons" with the switch on)
      await sp.locator('.settings-nav-group button', { hasText: LANG === 'en' ? 'Plugins' : '插件' }).first().click()
      await sp.locator('.mk-card').first().waitFor({ timeout: 20_000 })
      await sp.waitForTimeout(1500)
      check('switch off: no "N add-ons" on the cards', await sp.locator('[data-addon-count]').count() === 0)
      fs.writeFileSync(path.join(OUT, `${tag}-off-list.html`), normHtml(await sp.locator('.mk-body').evaluate((el) => el.innerHTML)))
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

// ───────────────────────── C7: content add-ons (--content[=probe|flow|novault|shots]) ─────────────────────────
// Needs ids-c7.json (seed-c7.mjs). Signed in as lin; an isolated vault; the real Flashcards plugin.
//   probe    step 0 (below)
//   flow     subscribe from the add-on's page (card facts, files land byte for byte, no plugin, record, account) →
//            "Show in file tree" → Flashcards opens the deck → the plugin install path refuses it → unsubscribe (a changed
//            deck stays, the rest to the vault trash) → subscribed from elsewhere: folder there without a record = "already
//            there"; gone = "Place in this vault" → a new version: "Save a new copy" beside it; "Leave it" → a failure half
//            way (test seam): nothing left, no staging folder, the staging name is one the bundled Extend's sync skips →
//            a collection with a content entry → a fresh home (another device): the restore never places content
//   novault  no vault open: the card says so and cannot go
//   shots    the confirm card, the unsubscribe card, Subscribed add-ons, a collection's card (--dark / --lang=en / --narrow)
// probe (step 0): the real Flashcards plugin × a deck written into the content add-on's folder (Plugins/market-<id>/) of an
// isolated vault: the file tree lists it as a Flashcards deck right away; Flashcards' own lists (deck count on the review
// board, the deck list) pick a deck up only once that deck has been opened, as with any deck Flashcards did not write
// itself (its index learns decks it created, opened or reviewed; it does not scan the vault). Two decks, one opened.
const C7_MODE = arg('content') || (flag('content') ? 'all' : '')
const REPO_ROOT = path.resolve(__dirname, '../../..')
const FLASHCARDS_SRC = process.env.FLASHCARDS_PLUGIN || [
  path.join(REPO_ROOT, 'Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  path.join(REPO_ROOT, '../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  path.join(REPO_ROOT, '../../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
].find((p) => fs.existsSync(path.join(p, 'manifest.json')))
const FC_ROOT = ':is(.forsion-flashcards, .fc-root)'
/** c2Home + the real Flashcards plugin + an isolated vault (all four config files: an unpackaged run reads `<dir>-dev`). */
function c7Home(stubUrl, { addonsOn = true, who = 'lin', flashcards = true } = {}) {
  const home = c2Home(stubUrl, { addonsOn, who })
  if (flashcards) {
    if (!FLASHCARDS_SRC) throw new Error('the Flashcards plugin checkout is missing (set FLASHCARDS_PLUGIN)')
    const fc = path.join(home, 'plugins', 'flashcards')
    fs.mkdirSync(fc, { recursive: true })
    for (const f of ['manifest.json', 'main.js', 'icon.png']) if (fs.existsSync(path.join(FLASHCARDS_SRC, f))) fs.copyFileSync(path.join(FLASHCARDS_SRC, f), path.join(fc, f))
  }
  const vault = path.join(home, 'Vault')
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(vault, 'Welcome.md'), '# Welcome\n')
  for (const dir of [path.join(home, 'userdata'), path.join(home, 'userdata-dev')]) {
    fs.mkdirSync(dir, { recursive: true })
    for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) fs.writeFileSync(path.join(dir, f), JSON.stringify({ lastVault: vault, localVault: vault }))
  }
  return { home, vault }
}
const deckText = (name, n) => { const l = ['---', `deck: ${name}`, 'fsrs: {}', '---', '']; for (let i = 1; i <= n; i++) l.push(`<!-- card:c${i} -->`, `Q: ${name} question ${i}`, `A: Answer ${i}`, ''); return l.join('\n') }
async function notesSpace(win) {
  await win.waitForSelector('.dv-groupview', { timeout: 40_000 })
  await win.locator(`.rb-space[aria-label="${LANG === 'en' ? 'Notes' : '笔记'}"]`).first().click({ timeout: 15_000 })
  await win.waitForSelector('.amx-tree .t2s-search input', { timeout: 20_000 })
}
async function treeFind(win, q) {
  const input = win.locator('.amx-tree .t2s-search input').first()
  await input.fill(''); await input.fill(q); await win.waitForTimeout(600)
  return win.locator('.amx-tree .t2s-srow', { hasText: q })
}
async function reviewBoard(win) {
  const ok = await runPalette(win, LANG === 'en' ? 'Open review board' : '打开复习台', async () => (await win.locator(`[data-plugin-view-host] ${FC_ROOT} [data-count]`).count()) > 0)
  if (!ok) return null
  await win.waitForFunction((sel) => /\d/.test(document.querySelector(sel)?.textContent || ''), `[data-plugin-view-host] ${FC_ROOT} [data-count]`, { timeout: 15_000 }).catch(() => {})
  return (await win.locator(`[data-plugin-view-host] ${FC_ROOT} [data-count]`).first().innerText()).trim()
}

async function runC7Probe(stub, homes, logs, errors) {
  const ITEM = '0b7c1f9e-4d2a-4c3b-9e8f-1a2b3c4d5e6f'
  const folder = `Plugins/market-${ITEM}`
  const { home, vault } = c7Home(stub.url, { who: null }); homes.push(home)
  fs.mkdirSync(path.join(vault, folder, 'N3'), { recursive: true })
  fs.writeFileSync(path.join(vault, folder, 'N3', 'Probe verbs.deck.md'), deckText('Probe verbs', 3))
  fs.writeFileSync(path.join(vault, folder, 'N3', 'Probe nouns.deck.md'), deckText('Probe nouns', 2))
  const { app, win } = await c2Launch(home, stub.url, logs)
  win.on('pageerror', (e) => errors.push(String(e?.message || e)))
  try {
    await settle(app, win, 1500, 15_000)
    await notesSpace(win)
    const rows = await treeFind(win, 'Probe verbs')
    const listed = await rows.count()
    const listedFiles = await win.evaluate(async () => (await window.amadeus.listPlugins()).map((p) => p.id))
    check('P0a the real Flashcards plugin is loaded', listedFiles.includes('flashcards'), listedFiles.join(','))
    check(`P0b the file tree lists the deck in ${folder.replace(ITEM, '<id>')}/N3/`, listed === 1, `rows ${listed}`)
    const before = await reviewBoard(win)
    check('P0c before it is opened, Flashcards\' own count does not include it (its index only learns decks it wrote, opened or reviewed)', before !== null && /(^|\D)0(\D|$)/.test(before), before)
    await (await treeFind(win, 'Probe verbs')).first().click()
    const opened = await waitUntil(async () => (await win.locator(`${FC_ROOT} .fc-cardbox`).count()) === 3, 20_000)
    check('P0d clicking it opens Flashcards\' deck view (a Flashcards file type, not a plain note)', opened)
    await win.waitForTimeout(1500)
    const after = await reviewBoard(win)
    check('P0e after one open, Flashcards counts that deck only (review board: 1 deck; the other deck in the same folder, never opened, is not counted)', after !== null && /(^|\D)1(\D|$)/.test(after), after)
    check('P0g the unopened deck is still listed by the file tree', (await (await treeFind(win, 'Probe nouns')).count()) === 1)
    const index = (() => { try { return JSON.parse(fs.readFileSync(path.join(vault, 'Plugins', 'flashcards', '.deck-index.json'), 'utf8')) } catch { return null } })()
    check('P0f Flashcards\' index points at the opened deck where it lies, and only at it', !!index && index.decks.length === 1 && index.decks[0].path === `${folder}/N3/Probe verbs.deck.md`, JSON.stringify(index?.decks?.map((d) => d.path)))
    await win.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-c7-probe.png`) })
  } finally { await app.close().catch(() => {}) }
}

const C7 = C7_MODE && C7_MODE !== 'probe' && fs.existsSync(path.join(FIX, 'ids-c7.json')) ? read('ids-c7.json') : {}
const contentFolder = (id) => `Plugins/market-${id}`
const ledgerOf = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, '.market-content', 'installs.json'), 'utf8')) } catch { return null } }
/** Every name under the vault (the trash excluded) that looks like a staging folder or a file in one. */
function stagingLeft(vault) {
  const out = []
  const walk = (dir, rel) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (e.name === '.trash') continue; const r = rel ? `${rel}/${e.name}` : e.name; if (/\.tmp-/.test(e.name)) out.push(r); if (e.isDirectory()) walk(path.join(dir, e.name), r) } }
  try { walk(vault, '') } catch { /* no vault */ }
  return out
}
/** Every path under the vault except its trash (to see that a failed copy left nothing, whatever it was called). */
function vaultTree(vault) {
  const out = []
  const walk = (dir, rel) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (!rel && e.name === '.trash') continue; const r = rel ? `${rel}/${e.name}` : e.name; out.push(r); if (e.isDirectory()) walk(path.join(dir, e.name), r) } }
  try { walk(vault, '') } catch { /* no vault */ }
  return out.sort()
}
const trashOriginals = (vault) => { try { return Object.values(JSON.parse(fs.readFileSync(path.join(vault, '.trash', '.meta.json'), 'utf8'))).map((m) => m.original).sort() } catch { return [] } }
/** The temp-name rules of the Extend bundled with this build (its two vault-sync engines), read from the bundle itself. */
function extendSkipRules() {
  const file = path.join(APP, 'node_modules/@forsion/extend/dist/desktop.mjs')
  const src = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const rules = []
  for (const lit of ['/\\.tmp-\\d+-\\d+-\\d+$/', '/\\.tmp-[0-9]|\\.lock$|-(wal|shm)$/']) if (src.includes(lit)) rules.push(new RegExp(lit.slice(1, -1)))
  return rules
}
const stagingLogged = (logs) => logs.join('').split('\n').map((l) => /\[market-content\] staging (.+)$/.exec(l)?.[1]?.trim()).filter(Boolean)
/** Publish a new version of a content add-on as kai, approved by admin (light review: the content ref the list shows). */
async function publishContent(id, manifest, files) {
  const JSZip = require(path.join(APP, 'node_modules/jszip'))
  const z = new JSZip()
  z.file('manifest.json', JSON.stringify(manifest, null, 2))
  for (const [p, body] of Object.entries(files)) z.file(p, body)
  const fd = new FormData()
  fd.append('parents', JSON.stringify({ flashcards: C7.flashcards }))
  fd.append('zip', new Blob([await z.generateAsync({ type: 'nodebuffer' })], { type: 'application/zip' }), 'update.zip')
  const r = await fetch(`${SERVER}/api/market/mine/${id}/update`, { method: 'POST', headers: { Authorization: `Bearer ${TOKENS.kai.token}` }, body: fd })
  if (!r.ok) throw new Error(`update ${id} → ${r.status} ${await r.text()}`)
  const list = (await api('admin', 'GET', '/admin/market/items?status=pending&pageSize=100')).json
  const x = (list?.items || []).find((y) => y.id === id)
  const ref = x?.pendingUpdate?.content?.ref ?? x?.content?.ref
  const ok = await api('admin', 'POST', `/admin/market/items/${id}/review`, { action: 'approve', note: '', parents: { flashcards: C7.flashcards }, ...(ref ? { contentRef: ref } : {}) })
  if (ok.status !== 200) throw new Error(`approve ${id} → ${ok.status} ${JSON.stringify(ok.json)}`)
}
const n3Manifest = (version) => ({ id: C7.n3Package || 'flashcards-n3', name: 'N3 decks', version, apiVersion: 2, extends: { id: 'flashcards' }, content: { root: 'content' } })
const n3Package = (version) => Object.fromEntries([...Object.entries(C7.n3Files).map(([p, b]) => [`content/${p}`, version === '1.0.0' ? b : `${b}\n<!-- ${version} -->\n`]), ['content/cover.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')]])
const notice = (sp) => sp.locator('[data-panel-notice]').first()
async function c7Shot(sp, name) {
  await sp.waitForTimeout(400)
  const f = path.join(OUT, `${LANG}-${MODE}${NARROW ? '-narrow' : ''}-c7-${name}.png`)
  await sp.screenshot({ path: f })
  const wide = await sp.evaluate(() => { const vw = document.documentElement.clientWidth; return [...document.querySelectorAll('.mk-addon-confirm *, .un-dlg *, .mk-subs *, .mk-coll-confirm *')].filter((e) => e.getBoundingClientRect().right > vw + 1).length })
  console.log('shot', f, wide ? `overflow in ${wide} element(s)` : '')
  return wide
}

async function runC7Flow(stub, homes, logs, errors) {
  if (!C7.n3) throw new Error('ids-c7.json missing: run seed-c7.mjs')
  for (const id of [C7.n3, C7.kana]) await api('lin', 'DELETE', `/market/items/${id}/subscription`)
  const folder = contentFolder(C7.n3)
  const { home, vault } = c7Home(stub.url, { who: 'lin' }); homes.push(home)
  const { app, win } = await c2Launch(home, stub.url, logs)
  win.on('pageerror', (e) => errors.push(String(e?.message || e)))
  const at = (...p) => path.join(vault, folder, ...p)
  try {
    await settle(app, win, 1500, 15_000)
    // ── C7-1 subscribe from its own page ──
    let sp = await detailOf(app, win, C7.n3, C7.n3Name || 'N3 decks')
    sp.on('pageerror', (e) => errors.push(String(e?.message || e)))
    await sp.locator('.mk-detail-actions [data-addon-subscribe="off"]').first().click({ timeout: 15_000 })
    const card = sp.locator(`[data-addon-confirm="${C7.n3}"]`)
    await card.locator('[data-addon-confirm-row="content-folder"][data-content-here="absent"]').waitFor({ timeout: 15_000 })
    const folderText = await card.locator('[data-addon-confirm-row="content-folder"]').innerText()
    check('C7-1a the card names the target folder (the work folder of market-<id>), the file count and size', folderText.includes(folder) && /3 (个文件|files) · \d/.test(folderText), folderText.replace(/\s+/g, ' '))
    check('C7-1b the card says: your own copy, nothing runs, some plugins want each file opened once; no data-access row',
      await card.locator('[data-content-note="own-copy"]').count() === 1 && await card.locator('[data-content-note="open-once"]').count() === 1 && await card.locator('[data-addon-confirm-row="data-access"], [data-data-access]').count() === 0)
    await card.locator('[data-addon-confirm-go]').click()
    const landed = await waitUntil(async () => fs.existsSync(at('N3', 'Verbs.deck.md')) && fs.existsSync(at('cover.png')), 30_000)
    const same = landed && Object.entries(C7.n3Files).every(([p, b]) => fs.readFileSync(at(...p.split('/')), 'utf8') === b)
    check('C7-1c the files land in the folder byte for byte (only what is under content.root)', same && !fs.existsSync(at('README.md')) && !fs.existsSync(at('manifest.json')), fs.existsSync(path.join(vault, folder)) ? fs.readdirSync(path.join(vault, folder), { recursive: true }).join(',') : 'no folder')
    check('C7-1d never installed as a plugin (no plugin folder, not in the install records)', !fs.existsSync(path.join(home, 'plugins', `market-${C7.n3}`)) && !(await installedHere(win)).includes(`market-${C7.n3}`))
    const led = ledgerOf(home)
    check('C7-1e the record is on this device, for this vault (realpath), with each file\'s digest', led?.records?.length === 1 && led.records[0].folder === folder && led.records[0].vault === fs.realpathSync(vault) && led.records[0].files.length === 3, JSON.stringify(led?.records?.map((r) => [r.folder, r.files.length])))
    check('C7-1f subscribed on the account', (await subscribedIds()).includes(C7.n3))
    const staged = stagingLogged(logs)
    const rules = extendSkipRules()
    check('C7-1g the staging folder\'s name is one both sync engines of the bundled Extend skip, and nothing of it is left', staged.length >= 1 && rules.length === 2 && staged.every((d) => rules.every((re) => re.test(path.basename(d))) && path.basename(d).startsWith('.')) && stagingLeft(vault).length === 0, `${staged.map((d) => path.basename(d)).join(',')} rules ${rules.length}`)
    // ── C7-2 Show in file tree (a cross-window path: the Store's own window asks the main window) ──
    // first put the main window on a Space with no note tree, so the switch is the main window's own doing
    const treeShown = () => win.locator('.amx-tree').evaluateAll((els) => els.some((e) => e.getClientRects().length > 0)).catch(() => false)
    const notesOn = () => win.locator('.rb-space[data-space-id="amadeus"].on').count().then((n) => n > 0)
    const others = await win.locator('.rb-space[data-space-id]:not([data-space-id="amadeus"])').evaluateAll((els) => els.map((e) => e.getAttribute('data-space-id')))
    let away = ''
    for (const id of others) {
      await win.locator(`.rb-space[data-space-id="${id}"]`).first().click({ timeout: 5000 }).catch(() => {})
      await win.waitForTimeout(700)
      if (!(await notesOn()) && !(await treeShown())) { away = id; break }
    }
    check('C7-2a before: the main window is on another Space with no note tree', !!away && !(await notesOn()) && !(await treeShown()), `on ${away || '(none found)'} of ${others.join(',')}`)
    await notice(sp).locator('.mk-notice-action').click({ timeout: 10_000 })
    const flashed = await win.waitForSelector('.amx-tree .t2s-group.amx-flash', { timeout: 10_000 }).then((e) => e.innerText()).catch(() => '')
    const rowSeen = await win.locator('.amx-tree .t2s-group', { hasText: `market-${C7.n3}` }).first().evaluate((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight }).catch(() => false)
    check('C7-2b "Show in file tree" clicked in the Store\'s own window: the main window switches to Notes, shows its tree, the folder row is in view and flashes', (await notesOn()) && (await treeShown()) && rowSeen && flashed.includes(`market-${C7.n3}`), `notes ${await notesOn()} · tree ${await treeShown()} · row in view ${rowSeen} · flashed "${flashed}"`)
    await win.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-c7-revealed.png`) })
    // the test account may still owe the terms notice ("Got it"): it sits over the main window
    const terms = win.locator('.terms-backdrop button.primary')
    if (await terms.count()) await terms.click()
    await notesSpace(win)
    await (await treeFind(win, 'Verbs')).first().click()
    check('C7-3 Flashcards opens the placed deck (its deck view, 3 cards)', await waitUntil(async () => (await win.locator(`${FC_ROOT} .fc-cardbox`).count()) === 3, 20_000))
    // ── C7-6 the plugin install path refuses what the server marks as content ──
    const guard = await win.evaluate(async (id) => { try { await window.tangu.marketInstall(id); return 'installed' } catch (e) { return String(e?.message || e) } }, C7.n3)
    check('C7-6 installing it as a plugin is refused (main asks the server for the kind)', /content add-on/.test(guard) && !fs.existsSync(path.join(home, 'plugins', `market-${C7.n3}`)), guard)
    // ── C7-4 unsubscribe: a deck with the user's change stays ──
    fs.appendFileSync(at('N3', 'Verbs.deck.md'), '\nmy note\n')
    sp = await installedTab(app, win)
    await sp.locator(`[data-subscription="${C7.n3}"][data-subscription-state="content-placed"]`).waitFor({ timeout: 15_000 })
    await sp.locator(`[data-subscription-unsubscribe="${C7.n3}"]`).click()
    const dlg = sp.locator('[data-uninstall-dialog]')
    await dlg.locator('.un-row').nth(3).waitFor({ timeout: 15_000 })
    const rows = (await dlg.locator('.un-row').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '))
    check('C7-4a the card counts this vault\'s files: 2 unchanged to the trash, 1 changed kept', /(没改过的 2 个文件|^2 unchanged files)/.test(rows[1]) && /(^改过的 1 个文件|^1 changed file)/.test(rows[2]) && rows.length === 4, rows.join(' | '))
    await c7Shot(sp, 'unsubscribe-counts')
    await dlg.locator('[data-danger]').click()
    await waitUntil(async () => !fs.existsSync(at('N3', 'Nouns.deck.md')), 15_000)
    const trashed = trashOriginals(vault)
    check('C7-4b unchanged files went to this vault\'s trash (restorable); the changed deck stayed as the user left it', !fs.existsSync(at('cover.png')) && fs.readFileSync(at('N3', 'Verbs.deck.md'), 'utf8').endsWith('my note\n') && trashed.includes(`${folder}/N3/Nouns.deck.md`) && trashed.includes(`${folder}/cover.png`), trashed.join(','))
    check('C7-4c off the account; the record is gone', !(await subscribedIds()).includes(C7.n3) && ledgerOf(home)?.records?.length === 0)
    // ── C7-5 subscribed elsewhere (another device): the folder there without a record = already there; gone = place ──
    await api('lin', 'PUT', `/market/items/${C7.n3}/subscription`)
    sp = await installedTab(app, win)
    const there = await sp.locator(`[data-subscription="${C7.n3}"][data-subscription-state="content-there"]`).waitFor({ timeout: 15_000 }).then(() => true, () => false)
    check('C7-5a its folder is here without a record: "already there", nothing offered to copy or delete', there && await sp.locator(`[data-subscription-place="${C7.n3}"]`).count() === 0)
    fs.rmSync(path.join(vault, folder), { recursive: true, force: true })
    sp = await installedTab(app, win)
    await sp.locator(`[data-subscription-place="${C7.n3}"]`).click({ timeout: 15_000 })
    await sp.locator('[data-addon-confirm-go][data-addon-confirm-content="absent"]').click({ timeout: 15_000 })
    check('C7-5b gone: "Place in this vault" → the same card → the files again', await waitUntil(async () => fs.existsSync(at('N3', 'Nouns.deck.md')), 30_000) && ledgerOf(home)?.records?.length === 1)
    // ── C7-7 a new version: offered only; "Save a new copy" beside it; "Leave it" remembers that version ──
    await publishContent(C7.n3, n3Manifest('1.1.0'), n3Package('1.1.0'))
    sp = await installedTab(app, win)
    await sp.locator(`[data-subscription-save-new="${C7.n3}"]`).click({ timeout: 15_000 })
    const title = await sp.locator(`[data-addon-confirm="${C7.n3}"] .dialog-title`).innerText()
    await sp.locator('[data-addon-confirm-go][data-addon-confirm-content="placed"]').click({ timeout: 15_000 })
    const copyDir = path.join(vault, `${folder} (v1.1.0)`)
    const copied = await waitUntil(async () => fs.existsSync(path.join(copyDir, 'N3', 'Verbs.deck.md')), 30_000)
    check('C7-7a "Save a new copy" (v1.1.0) goes into a new folder beside it; the first copy is not touched', copied && title.includes('1.1.0') && fs.readFileSync(path.join(copyDir, 'N3', 'Verbs.deck.md'), 'utf8').includes('1.1.0') && fs.readFileSync(at('N3', 'Verbs.deck.md'), 'utf8') === C7.n3Files['N3/Verbs.deck.md'], title)
    await publishContent(C7.n3, n3Manifest('1.2.0'), n3Package('1.2.0'))
    sp = await installedTab(app, win)
    await sp.locator(`[data-subscription-leave="${C7.n3}"]`).click({ timeout: 15_000 })
    await sp.waitForTimeout(800)
    sp = await installedTab(app, win)
    await sp.locator(`[data-subscription="${C7.n3}"]`).waitFor({ timeout: 15_000 })
    check('C7-7b "Leave it": 1.2.0 is not offered again in this vault (nothing copied)', await sp.locator(`[data-subscription-save-new="${C7.n3}"]`).count() === 0 && !fs.existsSync(path.join(vault, `${folder} (v1.2.0)`)))
    // ── C7-8 a failure half way (test seam, unpackaged builds only): nothing left ──
    logs.length = 0
    const treeBefore = vaultTree(vault)
    await app.evaluate(() => { process.env.FORSION_TEST_CONTENT_FAIL_AT = '2' })
    sp = await detailOf(app, win, C7.n3, C7.n3Name || 'N3 decks')
    await sp.locator('[data-market-detail-tab="versions"]').click()
    await sp.locator('[data-market-version="1.0.0"] button').click({ timeout: 15_000 })
    await sp.locator('[data-addon-confirm-go]').click({ timeout: 15_000 })
    const failedText = await notice(sp).innerText({ timeout: 20_000 }).catch(() => '')
    await app.evaluate(() => { delete process.env.FORSION_TEST_CONTENT_FAIL_AT })
    const failStaged = stagingLogged(logs)
    const treeAfter = vaultTree(vault)
    const leftOver = treeAfter.filter((x) => !treeBefore.includes(x))
    check('C7-8a a copy failing half way: the user is told; the vault is exactly as before (no folder, no staging folder, whatever its name)', /injected failure/.test(failedText) && !fs.existsSync(path.join(vault, `${folder} (v1.0.0)`)) && leftOver.length === 0 && treeAfter.length === treeBefore.length, `${failedText.replace(/\s+/g, ' ')} | left ${leftOver.join(',')}`)
    check('C7-8b the staging folder it used is named so both sync engines of the bundled Extend skip it (never queued for upload)', failStaged.length === 1 && rules.every((re) => re.test(path.basename(failStaged[0]))), failStaged.map((d) => path.basename(d)).join(','))
    check('C7-8c nothing recorded for the failed copy', ledgerOf(home)?.records?.length === 2)
    // ── C7-9 a collection with a content entry ──
    sp = await detailOf(app, win, C7.flashcards, 'Flashcards')
    await addonsTab(sp)
    await sp.locator('[data-addons-view-pick="collections"]').click()
    await openCollection(sp, C7.collection)
    await sp.locator(`[data-collection-subscribe="${C7.collection}"]`).click()
    const entry = sp.locator(`[data-collection-confirm-entry="${C7.kana}"]`)
    await entry.waitFor({ timeout: 15_000 })
    await sp.waitForFunction((id) => document.querySelector(`[data-collection-confirm-entry="${id}"]`)?.getAttribute('data-collection-confirm-action') === 'install', C7.kana, { timeout: 15_000 }).catch(() => {})
    const pill = await entry.innerText()
    check('C7-9a the collection\'s card: the content entry will be placed, with its file count and size', (await entry.getAttribute('data-collection-confirm-action')) === 'install' && /1 (个文件|file) · /.test(pill), pill.replace(/\s+/g, ' '))
    await sp.locator('[data-collection-confirm-go]').click()
    const kanaAt = path.join(vault, contentFolder(C7.kana), 'Kana.deck.md')
    const placedKana = await waitUntil(async () => fs.existsSync(kanaAt), 30_000)
    await waitUntil(async () => await sp.locator('[data-collection-confirm-done]').count() === 1, 60_000)
    const kanaOut = await entry.getAttribute('data-collection-confirm-outcome')
    const clozeOut = await sp.locator(`[data-collection-confirm-entry="${C7.cloze}"]`).getAttribute('data-collection-confirm-outcome')
    check('C7-9b subscribing to it places the content entry (never the plugin install); the feature one goes its own way (installed, or already here)', placedKana && kanaOut === 'installed' && !fs.existsSync(path.join(home, 'plugins', `market-${C7.kana}`)) && (await subscribedIds()).includes(C7.kana) && ['installed', 'here'].includes(clozeOut) && (await subscribedIds()).includes(C7.cloze), `kana ${kanaOut} cloze ${clozeOut}`)
  } finally { await app.close().catch(() => {}) }
  // ── C7-10 another device: the restore never places content ──
  const other = c7Home(stub.url, { who: 'lin' }); homes.push(other.home)
  const o = await c2Launch(other.home, stub.url, logs)
  o.win.on('pageerror', (e) => errors.push(String(e?.message || e)))
  try {
    await settle(o.app, o.win, 3000, 30_000)
    await o.win.waitForTimeout(4000)
    check('C7-10a a fresh device with these subscriptions: nothing placed into its vault, nothing installed as a plugin', !fs.existsSync(path.join(other.vault, 'Plugins', `market-${C7.n3}`)) && !fs.existsSync(path.join(other.vault, 'Plugins', `market-${C7.kana}`)) && !fs.existsSync(path.join(other.home, 'plugins', `market-${C7.n3}`)))
    const sp = await installedTab(o.app, o.win)
    check('C7-10b Subscribed add-ons there offers "Place in this vault"', await sp.locator(`[data-subscription="${C7.n3}"][data-subscription-state="content-absent"] [data-subscription-place]`).waitFor({ timeout: 15_000 }).then(() => true, () => false))
  } finally { await o.app.close().catch(() => {}) }
}

async function runC7NoVault(stub, homes, logs, errors) {
  await api('lin', 'DELETE', `/market/items/${C7.n3}/subscription`)
  // No vault configured, and the default one cannot be made (its workspace is a plain file): no local vault is open
  const home = c2Home(stub.url, { who: 'lin' }); homes.push(home)
  fs.writeFileSync(`${home}-workspace`, 'not a folder\n')
  const { app, win } = await c2Launch(home, stub.url, logs)
  win.on('pageerror', (e) => errors.push(String(e?.message || e)))
  try {
    await settle(app, win, 1500, 15_000)
    const sp = await detailOf(app, win, C7.n3, C7.n3Name || 'N3 decks')
    await sp.locator('.mk-detail-actions [data-addon-subscribe="off"]').first().click({ timeout: 15_000 })
    const note = await sp.locator('[data-addon-confirm-note="content-blocked"]').innerText({ timeout: 15_000 }).catch(() => '')
    check('C7-11 no vault open: the card says so and cannot go (nothing subscribed)', !!note && await sp.locator('[data-addon-confirm-go]').isDisabled() && !(await subscribedIds()).includes(C7.n3), note)
  } finally { await app.close().catch(() => {}) }
}

async function runC7Shots(stub, homes, logs, errors) {
  await api('lin', 'DELETE', `/market/items/${C7.kana}/subscription`)
  await api('lin', 'PUT', `/market/items/${C7.n3}/subscription`)
  const { home } = c7Home(stub.url, { who: 'lin' }); homes.push(home)
  const { app, win } = await c2Launch(home, stub.url, logs)
  win.on('pageerror', (e) => errors.push(String(e?.message || e)))
  let wide = 0
  try {
    await settle(app, win, 1500, 15_000)
    let sp = await detailOf(app, win, C7.kana, C7.kanaName || 'Kana decks')
    if (NARROW) await c2Resize(app, sp, 390, 820)
    await sp.locator('.mk-detail-actions [data-addon-subscribe="off"]').first().click({ timeout: 15_000 })
    await sp.locator('[data-addon-confirm-row="content-folder"][data-content-here="absent"]').waitFor({ timeout: 15_000 })
    wide += await c7Shot(sp, 'confirm')
    await sp.keyboard.press('Escape')
    sp = await installedTab(app, win)
    if (NARROW) await c2Resize(app, sp, 390, 820)
    await sp.locator(`[data-subscription="${C7.n3}"][data-subscription-state="content-absent"]`).waitFor({ timeout: 15_000 })
    await sp.locator(`[data-subscription="${C7.n3}"]`).scrollIntoViewIfNeeded()
    wide += await c7Shot(sp, 'subscribed')
    await sp.locator(`[data-subscription-unsubscribe="${C7.n3}"]`).click()
    await sp.locator('[data-uninstall-dialog] .un-row').nth(2).waitFor({ timeout: 15_000 })
    wide += await c7Shot(sp, 'unsubscribe')
    await sp.keyboard.press('Escape')
    sp = await detailOf(app, win, C7.flashcards, 'Flashcards')
    if (NARROW) await c2Resize(app, sp, 390, 820)
    await addonsTab(sp)
    await sp.locator('[data-addons-view-pick="collections"]').click()
    await openCollection(sp, C7.collection)
    await sp.locator(`[data-collection-subscribe="${C7.collection}"]`).click()
    await sp.locator(`[data-collection-confirm-entry="${C7.kana}"][data-collection-confirm-action="install"]`).waitFor({ timeout: 15_000 })
    wide += await c7Shot(sp, 'collection')
    check('C7 shots: nothing overflows sideways', wide === 0, `${wide}`)
  } finally { await app.close().catch(() => {}) }
}

async function runC7() {
  fs.mkdirSync(OUT, { recursive: true })
  const stub = await startStubEngine({ models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const homes = [], logs = [], errors = []
  try {
    if (C7_MODE === 'probe' || C7_MODE === 'all') await runC7Probe(stub, homes, logs, errors)
    if (C7_MODE === 'flow' || C7_MODE === 'all') await runC7Flow(stub, homes, logs, errors)
    if (C7_MODE === 'novault' || C7_MODE === 'all') await runC7NoVault(stub, homes, logs, errors)
    if (C7_MODE === 'shots') await runC7Shots(stub, homes, logs, errors)
    check('no page errors', errors.length === 0, errors.join(' | '))
  } catch (e) {
    failed++
    console.error('FAIL ', e?.stack || e)
    console.error(logs.slice(-30).join(''))
  } finally { await stub.close?.() }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  if (failed) console.log('temp homes kept:', homes.join(' '))
  else for (const h of homes) for (const d of [h, `${h}-workspace`]) fs.rmSync(d, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

// ───────────────────────── C3: may an add-on read its original plugin's saved data (--data-access) ─────────────────────────
// Publishes its own fixtures on the bed (a fresh tag each run): two originals "Abacus" and "Beads" (mori; each saves data
// at load), "Abacus reader" (kai, on Abacus) and the adapter "Abacus bridge" (kai, on both). The add-ons only expose
// re-read functions on globalThis.__c3 (ctx.base.data.read() / ctx.bases[pkg].data.read()), so a choice changed in
// Settings is seen without a reload. Signed in as lin, "Plugin add-ons" on.
//   home 1: subscribe "Abacus reader" with its data row UNticked → the add-on can't read; the main process refuses the
//     same read asked directly (peek + storage with `addon`) → Settings › Abacus › its "Read data" switch on → reads,
//     main gives it, the account has the choice → subscribe "Abacus bridge" with the Beads row unticked → Abacus side
//     reads, Beads side refused (renderer and main) → Settings › Beads › on → the account keeps both sides
//   home 2 (another device): the account says nothing for "Abacus reader" and Abacus-no / Beads-yes for the bridge →
//     restored: the reader can't read, its switch says "Your call"; the bridge reads only the Beads side
// INFO lines: what the channels the gate does not cover answer (readPluginData, storage without `addon`).
// Screenshots: <out>/<lang>-<mode>-c3-*.png (the confirm card with its data row, the settings section).
// Negative control: a build whose main-process gate (assertAddonMayRead) is a no-op turns the direct-IPC checks red.
const C3_MODE = flag('data-access')
const C3T = { tag: Date.now().toString(36) }
async function c3Publish(who, name, manifest, code, parents) {
  const JSZip = require(path.join(APP, 'node_modules/jszip'))
  const z = new JSZip()
  z.file('manifest.json', JSON.stringify({ main: 'main.js', version: '1.0.0', ...manifest }, null, 2))
  z.file('main.js', 'const c3 = (globalThis.__c3 = globalThis.__c3 || {})\n' + code)
  const fd = new FormData()
  for (const [k, v] of Object.entries({ type: 'amadeus-plugin', source: 'zip', name, summary: name, minAppVersion: '2.0.0', ...(parents ? { parents: JSON.stringify(parents) } : {}) })) fd.append(k, v)
  fd.append('zip', new Blob([await z.generateAsync({ type: 'nodebuffer' })], { type: 'application/zip' }), `${manifest.id}.zip`)
  const r = await fetch(`${SERVER}/api/market/submit`, { method: 'POST', headers: { Authorization: `Bearer ${TOKENS[who].token}` }, body: fd })
  const j = await r.json().catch(() => null)
  if (!r.ok || !j?.id) throw new Error(`submit ${name} → ${r.status} ${JSON.stringify(j)}`)
  const ok = await api('admin', 'POST', `/admin/market/items/${j.id}/review`, { action: 'approve', note: '', ...(parents ? { parents } : {}) })
  if (ok.status !== 200) throw new Error(`approve ${name} → ${ok.status} ${JSON.stringify(ok.json)}`)
  return j.id
}
const c3Read = (fn) => `c3.${fn} = () => Promise.resolve().then(() => READ).then((v) => 'ok:' + JSON.stringify(v), (e) => 'denied:' + ((e && (e.reason || e.code)) || String(e)))\n`
async function c3Seed() {
  const t = C3T.tag
  const P = { abacus: `abacus-${t}`, beads: `beads-${t}` }
  const ids = { P }
  ids.abacus = await c3Publish('mori', `Abacus ${t}`, { id: P.abacus, name: `Abacus ${t}`, apiVersion: 1 }, 'void ctx.saveData?.({ beads: 3 })\n')
  ids.beads = await c3Publish('mori', `Beads ${t}`, { id: P.beads, name: `Beads ${t}`, apiVersion: 1 }, 'void ctx.saveData?.({ rows: 7 })\n')
  ids.reader = await c3Publish('kai', `Abacus reader ${t}`, { id: `abacus-reader-${t}`, name: `Abacus reader ${t}`, apiVersion: 2, extends: { id: P.abacus } },
    c3Read('reader').replace('READ', 'ctx.base.data.read()') + 'c3.readerUp = 1\n', { [P.abacus]: ids.abacus })
  ids.bridge = await c3Publish('kai', `Abacus bridge ${t}`, { id: `abacus-bridge-${t}`, name: `Abacus bridge ${t}`, apiVersion: 2, extends: [{ id: P.abacus }, { id: P.beads }] },
    c3Read('bridgeA').replace('READ', `ctx.bases[${JSON.stringify(P.abacus)}].data.read()`) + c3Read('bridgeB').replace('READ', `ctx.bases[${JSON.stringify(P.beads)}].data.read()`) + 'c3.bridgeUp = 1\n',
    { [P.abacus]: ids.abacus, [P.beads]: ids.beads })
  const card = (await api('lin', 'GET', `/market/items/${ids.abacus}/addons`)).json?.items?.find((x) => x.id === ids.bridge)
  if ((card?.addon?.parents || []).length !== 2) throw new Error(`the adapter card does not list two originals: ${JSON.stringify(card?.addon)}`)
  return ids
}
async function c3Shot(page, name) {
  await page.waitForTimeout(350)
  const f = path.join(OUT, `${LANG}-${MODE}-c3-${name}.png`)
  await page.screenshot({ path: f })
  console.log('shot', f)
}
async function runC3() {
  fs.mkdirSync(OUT, { recursive: true })
  if ((await (await fetch(`${SERVER}/api/features`)).json()).market_addons !== true) throw new Error('the server switch must be on')
  const ids = await c3Seed()
  const { P } = ids
  const M = (id) => `market-${id}`
  console.log('fixtures', JSON.stringify(ids))
  const stub = await startStubEngine({ models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const homes = []
  const logs = []
  const errors = []
  let app = null, sp = null, win = null, home = null
  const close = async () => { if (app) await app.close().catch(() => {}); app = null; sp = null }
  const watch = (w) => w.on('pageerror', (e) => errors.push(String(e?.message || e)))
  // in the main window, where the plugins run
  const readFn = (fn) => win.evaluate(async (f) => { const g = globalThis.__c3?.[f]; return g ? await g() : 'not-loaded' }, fn)
  const waitRead = async (fn, want, ms = 15_000) => { let last = ''; const ok = await waitUntil(async () => want.test(last = await readFn(fn)), ms); return { ok, last } }
  const peek = (base, addon) => win.evaluate(async ([b, a]) => { try { return 'ok:' + await window.amadeusLocal.peekPluginData(b, a) } catch (e) { return 'err:' + String(e?.message || e) } }, [base, addon])
  const storage = (base, addon) => win.evaluate(async ([b, a]) => { try { return 'ok:' + JSON.stringify(await window.amadeusLocal.pluginStorage({ id: b, op: 'list', path: '', ...(a === null ? {} : { addon: a }) })) } catch (e) { return 'err:' + String(e?.message || e) } }, [base, addon])
  const DENIED = /addon-data-denied: not-allowed/
  const fileChoices = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'addon-data-access.json'), 'utf8')).choices || {} } catch { return null } }
  const cell = async (id) => ((await api('lin', 'GET', '/market/subscriptions')).json?.items || []).find((x) => x.itemId === id)?.dataAccess
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const settingsAt = async (baseId, sel) => {
    await win.evaluate((t) => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: t, nonce: Date.now() } }), `fplugin:${M(baseId)}`)
    let st = null
    await waitUntil(async () => { for (const w of app.windows()) if (w.url().includes('window=floating') && await w.locator(sel).count()) { st = w; return true } return false }, 20_000)
    if (st) { watch(st); await st.emulateMedia({ colorScheme: MODE }) }
    return st
  }
  const dataSwitch = (st, addonId, pkg) => st.locator(`[data-addon-data="${M(addonId)}"][data-addon-data-base="${pkg}"]`)
  try {
    // ── home 1 ──
    home = c2Home(stub.url); homes.push(home)
    ;({ app, win } = await c2Launch(home, stub.url, logs)); watch(win)
    await settle(app, win)
    sp = await detailOf(app, win, ids.abacus, `Abacus ${C3T.tag}`); watch(sp)
    await c2Resize(app, sp, 1280, 900)
    await addonsTab(sp)
    // "Abacus reader": the card has one data row for Abacus, ticked; untick it and subscribe (Abacus is installed first)
    await row(sp, ids.reader).locator('[data-addon-subscribe]').click(); await sp.locator('[data-addon-confirm]').waitFor()
    const readerRow = sp.locator(`[data-addon-confirm] [data-addon-data-row="${P.abacus}"]`)
    await readerRow.waitFor({ timeout: 10_000 })
    check('card: one data row per original, ticked by default', await sp.locator('[data-addon-confirm] [data-addon-data-row]').count() === 1 && await readerRow.getAttribute('data-addon-data-on') === 'on' && await readerRow.locator('input[type="checkbox"]').isChecked())
    await c3Shot(sp, '1-card')
    await readerRow.locator('input[type="checkbox"]').click()
    check('card: unticked', await readerRow.getAttribute('data-addon-data-on') === 'off')
    if (COMPACT || NARROW) await c2Resize(app, sp, COMPACT ? 720 : 390, COMPACT ? 520 : 844)
    await sp.locator('[data-addon-confirm-go]').click()
    const readerDialog = sp.locator(`[data-addon-confirm="${ids.reader}"]`)
    const review = await baseReview(readerDialog, ids.abacus)
    if (COMPACT || NARROW) check('the confirmation keeps the title in view', await sp.locator('[data-addon-confirm] .dialog-title').evaluate((title) =>
      title.getBoundingClientRect().top >= title.closest('[role="dialog"]').getBoundingClientRect().top))
    await c3Shot(sp, '1-base-review')
    await review.cancel.click()
    await sp.locator('[data-addon-confirm-go]:enabled').waitFor({ timeout: 10_000 })
    const installed = await installedHere(win)
    check('cancel Abacus: no install or subscription, data access stays off',
      !installed.includes(M(ids.abacus)) && !installed.includes(M(ids.reader))
      && !(await writes(app)).some((w) => w.path === `/api/market/items/${ids.reader}/subscription`)
      && !(await readerRow.locator('input[type="checkbox"]').isChecked()))
    await sp.locator('[data-addon-confirm-go]').click()
    const retry = await baseReview(readerDialog, ids.abacus)
    await retry.install.click()
    if (COMPACT || NARROW) await c2Resize(app, sp, 1280, 900)
    check('reader installed (Abacus first)', await waitUntil(async () => { const h = await installedHere(win); return h.includes(M(ids.reader)) && h.includes(M(ids.abacus)) }, 60_000))
    check('Abacus saved its data', await waitUntil(async () => fs.existsSync(path.join(home, 'plugins-data', `${M(ids.abacus)}.json`)), 30_000))
    check('reader loaded in the main window', await waitUntil(async () => await win.evaluate(() => !!globalThis.__c3?.reader), 30_000))
    check('unticked: kept on this device as "no" (addon-data-access.json)', await waitUntil(async () => same(fileChoices()?.[M(ids.reader)], { [P.abacus]: false }), 10_000), JSON.stringify(fileChoices()))
    check('unticked: the account has "no" for Abacus', await waitUntil(async () => same(await cell(ids.reader), { [ids.abacus]: false }), 10_000), JSON.stringify(await cell(ids.reader)))
    let r = await waitRead('reader', /^denied:/)
    check('unticked: ctx.base.data.read() is refused (not-allowed)', r.ok && /not-allowed/.test(r.last), r.last)
    let x = await peek(M(ids.abacus), M(ids.reader))
    check('unticked: main refuses the same read asked directly (peek with the add-on id)', DENIED.test(x), x)
    x = await storage(M(ids.abacus), M(ids.reader))
    check('unticked: main refuses the data folder asked directly (storage with `addon`)', DENIED.test(x), x)
    x = await peek(M(ids.abacus), undefined)
    check('peek without an add-on id is refused (no-addon)', /addon-data-denied: no-addon/.test(x), x)
    // ungated by design (see the PR): what they answer today
    console.log('INFO readPluginData(Abacus) from the window:', (await win.evaluate(async (b) => { try { return 'ok:' + JSON.stringify(await window.amadeusLocal.readPluginData(b)) } catch (e) { return 'err:' + String(e?.message || e) } }, M(ids.abacus))).slice(0, 160))
    console.log('INFO storage list without `addon` (a plugin\'s own folder):', (await storage(M(ids.abacus), null)).slice(0, 160))
    x = await peek(M(ids.abacus), 'c3-local-addon')
    check('a non-Store add-on id: main leaves it as before (the renderer judges "made here")', x.startsWith('ok:') && x.includes('"beads":3'), x.slice(0, 120))

    // Settings › Abacus › the reader's "Read data" switch: off → on
    let st = await settingsAt(ids.abacus, `[data-addon-data="${M(ids.reader)}"]`)
    check('settings: the reader has a "Read data" switch on Abacus\'s page, off', !!st && await dataSwitch(st, ids.reader, P.abacus).getAttribute('data-addon-data-state') === 'off')
    if (st) {
      await dataSwitch(st, ids.reader, P.abacus).scrollIntoViewIfNeeded().catch(() => {})
      await c3Shot(st, '2-settings')
      await dataSwitch(st, ids.reader, P.abacus).locator('[data-addon-data-switch]').click()
      check('settings: switched on', await waitUntil(async () => await dataSwitch(st, ids.reader, P.abacus).getAttribute('data-addon-data-state') === 'on', 10_000))
    }
    check('switched on: kept on this device', await waitUntil(async () => same(fileChoices()?.[M(ids.reader)], { [P.abacus]: true }), 10_000), JSON.stringify(fileChoices()))
    r = await waitRead('reader', /^ok:/)
    check('switched on: the reader reads at once (no restart)', r.ok && r.last.includes('"beads":3'), r.last)
    x = await peek(M(ids.abacus), M(ids.reader))
    check('switched on: main gives the same read asked directly', x.startsWith('ok:') && x.includes('"beads":3'), x.slice(0, 120))
    check('switched on: the account has "yes"', await waitUntil(async () => same(await cell(ids.reader), { [ids.abacus]: true }), 10_000), JSON.stringify(await cell(ids.reader)))

    // "Abacus bridge" (an adapter): two rows; untick Beads; Beads is installed first
    sp = await detailOf(app, win, ids.abacus, `Abacus ${C3T.tag}`); watch(sp)
    await addonsTab(sp)
    await row(sp, ids.bridge).locator('[data-addon-subscribe]').click(); await sp.locator('[data-addon-confirm]').waitFor()
    await sp.locator(`[data-addon-confirm] [data-addon-data-row="${P.beads}"]`).waitFor({ timeout: 10_000 })
    const rows = await sp.locator('[data-addon-confirm] [data-addon-data-row]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-addon-data-row'), e.getAttribute('data-addon-data-on')]))
    check('adapter card: a row for each original, both ticked', same(rows, [[P.abacus, 'on'], [P.beads, 'on']]), JSON.stringify(rows))
    await sp.locator(`[data-addon-confirm] [data-addon-data-row="${P.beads}"] input[type="checkbox"]`).click()
    await c3Shot(sp, '3-card-adapter')
    await sp.locator('[data-addon-confirm-go]').click()
    const bridgeDialog = sp.locator(`[data-addon-confirm="${ids.bridge}"]`)
    const beadsReview = await baseReview(bridgeDialog, ids.beads)
    await c3Shot(sp, '3-beads-review')
    await beadsReview.cancel.click()
    await bridgeDialog.locator('[data-addon-confirm-go]:enabled').waitFor({ timeout: 10_000 })
    check('cancel Beads from the Abacus page: no install or subscription and the choice is still off',
      !(await installedHere(win)).includes(M(ids.beads))
      && !(await writes(app)).some((w) => w.path === `/api/market/items/${ids.bridge}/subscription`)
      && !await bridgeDialog.locator(`[data-addon-data-row="${P.beads}"] input[type="checkbox"]`).isChecked())
    await bridgeDialog.locator('[data-addon-confirm-go]').click()
    await (await baseReview(bridgeDialog, ids.beads)).install.click()
    check('bridge installed (Beads first)', await waitUntil(async () => { const h = await installedHere(win); return h.includes(M(ids.bridge)) && h.includes(M(ids.beads)) }, 60_000))
    check('Beads saved its data', await waitUntil(async () => fs.existsSync(path.join(home, 'plugins-data', `${M(ids.beads)}.json`)), 30_000))
    check('bridge loaded', await waitUntil(async () => await win.evaluate(() => !!globalThis.__c3?.bridgeA), 30_000))
    check('adapter: kept here side by side', await waitUntil(async () => same(fileChoices()?.[M(ids.bridge)], { [P.abacus]: true, [P.beads]: false }), 10_000), JSON.stringify(fileChoices()))
    check('adapter: the account has both sides', await waitUntil(async () => same(await cell(ids.bridge), { [ids.abacus]: true, [ids.beads]: false }), 10_000), JSON.stringify(await cell(ids.bridge)))
    r = await waitRead('bridgeA', /^ok:/)
    check('adapter, ticked side (Abacus): reads', r.ok && r.last.includes('"beads":3'), r.last)
    r = await waitRead('bridgeB', /^denied:/)
    check('adapter, unticked side (Beads): refused', r.ok && /not-allowed/.test(r.last), r.last)
    x = await peek(M(ids.abacus), M(ids.bridge))
    check('adapter: main gives the ticked side asked directly', x.startsWith('ok:') && x.includes('"beads":3'), x.slice(0, 120))
    x = await peek(M(ids.beads), M(ids.bridge))
    check('adapter: main refuses the unticked side asked directly', DENIED.test(x), x)
    x = await peek(M(ids.beads), M(ids.reader))
    check('the reader (not on Beads) is refused Beads by main (not-extended)', /addon-data-denied: not-extended/.test(x), x)
    // Settings › Beads › the bridge's switch on: the account keeps both sides
    st = await settingsAt(ids.beads, `[data-addon-data="${M(ids.bridge)}"]`)
    check('settings on Beads\'s page: the bridge\'s Beads switch, off', !!st && await dataSwitch(st, ids.bridge, P.beads).getAttribute('data-addon-data-state') === 'off')
    if (st) await dataSwitch(st, ids.bridge, P.beads).locator('[data-addon-data-switch]').click()
    check('adapter, switched on in Settings: the account keeps both sides', await waitUntil(async () => same(await cell(ids.bridge), { [ids.abacus]: true, [ids.beads]: true }), 10_000), JSON.stringify(await cell(ids.bridge)))
    r = await waitRead('bridgeB', /^ok:/)
    check('adapter, Beads side switched on: reads', r.ok && r.last.includes('"rows":7'), r.last)
    await close()

    // ── home 2 (another device): the account says nothing for the reader, Abacus-no / Beads-yes for the bridge ──
    check('(account: no stance for the reader)', (await api('lin', 'PUT', `/market/items/${ids.reader}/subscription`, { dataAccess: {} })).status === 200 && same(await cell(ids.reader), {}))
    check('(account: the bridge Abacus-no, Beads-yes)', (await api('lin', 'PUT', `/market/items/${ids.bridge}/subscription`, { dataAccess: { [ids.abacus]: false, [ids.beads]: true } })).status === 200)
    home = c2Home(stub.url); homes.push(home)
    ;({ app, win } = await c2Launch(home, stub.url, logs)); watch(win)
    await settle(app, win)
    await win.evaluate((id) => window.tangu.marketInstall(id), ids.abacus)
    await win.evaluate((id) => window.tangu.marketInstall(id), ids.beads)
    await close()
    ;({ app, win } = await c2Launch(home, stub.url, logs)); watch(win)
    check('another device: both add-ons restored', await waitUntil(async () => { const h = await installedHere(win); return h.includes(M(ids.reader)) && h.includes(M(ids.bridge)) }, 90_000))
    check('another device: originals saved their data', await waitUntil(async () => fs.existsSync(path.join(home, 'plugins-data', `${M(ids.abacus)}.json`)) && fs.existsSync(path.join(home, 'plugins-data', `${M(ids.beads)}.json`)), 30_000))
    check('another device: add-ons loaded', await waitUntil(async () => await win.evaluate(() => !!(globalThis.__c3?.reader && globalThis.__c3?.bridgeA)), 30_000))
    const fc = fileChoices()
    check('another device: the account\'s answers kept here; none for the reader', fc !== null && (!fc[M(ids.reader)] || !(P.abacus in fc[M(ids.reader)])) && same(fc[M(ids.bridge)], { [P.abacus]: false, [P.beads]: true }), JSON.stringify(fc))
    r = await waitRead('reader', /^denied:/)
    check('another device, no stance: the reader can\'t read until asked', r.ok && /not-allowed/.test(r.last), r.last)
    x = await peek(M(ids.abacus), M(ids.reader))
    check('another device, no stance: main refuses it too', DENIED.test(x), x)
    r = await waitRead('bridgeA', /^denied:/)
    const rb = await waitRead('bridgeB', /^ok:/)
    check('another device, adapter: Abacus side refused, Beads side reads (as the account said)', r.ok && rb.ok && rb.last.includes('"rows":7'), `${r.last} | ${rb.last}`)
    st = await settingsAt(ids.abacus, `[data-addon-data="${M(ids.reader)}"]`)
    check('another device: the reader\'s switch says "Your call" (undecided)', !!st && await dataSwitch(st, ids.reader, P.abacus).getAttribute('data-addon-data-state') === 'undecided' && await dataSwitch(st, ids.reader, P.abacus).locator('[data-addon-state="data-undecided"]').count() === 1)
    if (st) { await dataSwitch(st, ids.reader, P.abacus).scrollIntoViewIfNeeded().catch(() => {}); await c3Shot(st, '4-settings-undecided') }
    check('no page errors', errors.length === 0, errors.join(' | '))
  } catch (e) {
    failed++
    console.error('FAIL ', e?.stack || e)
    console.error(logs.slice(-30).join(''))
    if (sp) await sp.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-c3-FAIL.png`) }).catch(() => {})
  } finally {
    await close()
    await stub.close?.()
    for (const k of ['reader', 'bridge']) await api('lin', 'DELETE', `/market/items/${ids[k]}/subscription`).catch(() => {})
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  if (failed) console.log('temp homes kept:', homes.join(' '))
  else for (const h of homes) for (const d of [h, `${h}-workspace`]) fs.rmSync(d, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

// ───────────────────────── F1: review fixes on the data choice and on collection subscriptions (--grants) ─────────────────────────
// Self-seeding like --data-access (needs only tokens.json; signed in as lin, "Plugin add-ons" on, an S9 server). Every
// step starts on a fresh home with Abacus installed through the Store IPC; each fails on a build without the fix:
//   G1 (R2 P1-3) addon-data-access.json can't be read and the account has no answer → the card's row is "Your call"
//      (unticked); subscribing untouched sends no choice and leaves the file as it was
//   G2 the file keeps "yes" for the add-on but can't be replaced → unticking and subscribing stops:
//      the card says why; nothing subscribed, nothing installed
//   G3 (R2 P1-2) this device has "no"; the account subscribes with no answer → the restore round installs it and the "no"
//      stays in the file
//   G4 (R2 P1-4) a collection's one click, the card unticked, and the PUT that carries the choice fails (injected) → next
//      start either replays the old cell (S9) or asks for confirmation without inventing an instance (grant-patch)
//   G6 (R2 P0-4, the collection half) the file keeps "yes" for a collection's add-on and can't be written → the card
//      unticked, the one click subscribes it, no grant PUT, it is not installed here and the card says why;
//      the previous choice stays unchanged on disk
//   G5 (R3 P1-4) right before the one click GET /market/mine fails (injected) → no POST, the card stays and says why;
//      once it reads again the one click goes with its skip list
// G5 runs last: on a build without the fix its one click goes the old way and the run stops there.
// Screenshots: <out>/<lang>-<mode>-f1-*.png (G1's, G2's, G6's and G5's cards). Leaves the bed's subscriptions as it found them.
const F1_MODE = flag('grants')
// Only the temporary C2 home, while submitting the card. Windows rejects replacing a read-only file.
// On Linux the rename depends on the parent directory. Keep the existing immutable-file test on macOS.
function blockGrantSave(file) {
  if (process.platform === 'darwin') {
    const flags = (flag) => require('child_process').execFileSync('chflags', [flag, file])
    flags('uchg')
    return () => flags('nouchg')
  }
  const target = process.platform === 'win32' ? file : path.dirname(file)
  const mode = fs.statSync(target).mode & 0o777
  fs.chmodSync(target, mode & ~0o222)
  return () => fs.chmodSync(target, mode)
}
async function runF1() {
  fs.mkdirSync(OUT, { recursive: true })
  if ((await (await fetch(`${SERVER}/api/features`)).json()).market_addons !== true) throw new Error('the server switch must be on')
  if ((await api('lin', 'GET', '/market/mine')).json?.collectionSubscriptions !== true) throw new Error('needs an S9 server (GET /market/mine says collectionSubscriptions)')
  const ids = await c3Seed()
  const { P } = ids
  const t = C3T.tag
  const M = (id) => `market-${id}`
  const reads = (k) => c3Read(k).replace('READ', 'ctx.base.data.read()') + `c3.${k}Up = 1\n`
  ids.readerB = await c3Publish('kai', `Abacus reader B ${t}`, { id: `abacus-reader-b-${t}`, name: `Abacus reader B ${t}`, apiVersion: 2, extends: { id: P.abacus } }, reads('readerB'), { [P.abacus]: ids.abacus })
  ids.readerC = await c3Publish('kai', `Abacus reader C ${t}`, { id: `abacus-reader-c-${t}`, name: `Abacus reader C ${t}`, apiVersion: 2, extends: { id: P.abacus } }, reads('readerC'), { [P.abacus]: ids.abacus })
  ids.readerD = await c3Publish('kai', `Abacus reader D ${t}`, { id: `abacus-reader-d-${t}`, name: `Abacus reader D ${t}`, apiVersion: 2, extends: { id: P.abacus } }, reads('readerD'), { [P.abacus]: ids.abacus })
  ids.own = await c3Publish('lin', `Abacus mine ${t}`, { id: `abacus-mine-${t}`, name: `Abacus mine ${t}`, apiVersion: 2, extends: { id: P.abacus } }, reads('own'), { [P.abacus]: ids.abacus })
  const collection = async (name, items) => {
    const c = await api('kai', 'POST', '/market/collections', { parentId: ids.abacus, name, summary: name, description: '', items: items.map((addonId) => ({ addonId })) })
    if (c.status !== 200 && c.status !== 201) throw new Error(`collection ${name} → ${c.status} ${JSON.stringify(c.json)}`)
    const ok = await api('admin', 'POST', `/admin/market/collections/${c.json.id}/review`, { action: 'approve', rev: c.json.rev })
    if (ok.status !== 200) throw new Error(`approve collection ${name} → ${ok.status} ${JSON.stringify(ok.json)}`)
    return c.json.id
  }
  ids.k4 = await collection(`F1 pending ${t}`, [ids.readerB])
  ids.k5 = await collection(`F1 skip ${t}`, [ids.readerC, ids.own])
  ids.k6 = await collection(`F1 not kept ${t}`, [ids.readerD])
  console.log('fixtures', JSON.stringify(ids))
  const stub = await startStubEngine({ models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const homes = []
  const logs = []
  const errors = []
  let app = null, sp = null, win = null, home = null
  const close = async () => { if (app) await app.close().catch(() => {}); app = null; sp = null }
  const watch = (w) => w.on('pageerror', (e) => errors.push(String(e?.message || e)))
  const file = () => path.join(home, 'addon-data-access.json')
  const fileChoices = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')).choices || {} } catch { return null } }
  const cell = async (id) => ((await api('lin', 'GET', '/market/subscriptions')).json?.items || []).find((x) => x.itemId === id)?.dataAccess
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const shot = async (w, name) => { await w.waitForTimeout(350); const f = path.join(OUT, `${LANG}-${MODE}-f1-${name}.png`); await w.screenshot({ path: f }); console.log('shot', f) }
  const inject = (x) => app.evaluate((_, y) => { globalThis.addonsInject.push(y) }, x)
  const unInject = () => app.evaluate(() => { globalThis.addonsInject.length = 0 })
  const freshHome = async (before) => {
    home = c2Home(stub.url); homes.push(home)
    if (before) before()
    ;({ app, win } = await c2Launch(home, stub.url, logs)); watch(win)
    await settle(app, win)
    await win.evaluate((id) => window.tangu.marketInstall(id), ids.abacus)
    check('(Abacus installed here)', await waitUntil(async () => (await installedHere(win)).includes(M(ids.abacus)), 60_000))
    await close()
    ;({ app, win } = await c2Launch(home, stub.url, logs)); watch(win)
    await settle(app, win)
  }
  const openCard = async (addonId) => {
    sp = await detailOf(app, win, ids.abacus, `Abacus ${t}`); watch(sp)
    await c2Resize(app, sp, 1280, 900)
    await addonsTab(sp)
    await row(sp, addonId).locator('[data-addon-subscribe]').click()
    await sp.locator('[data-addon-confirm]').waitFor()
    const r = sp.locator(`[data-addon-confirm] [data-addon-data-row="${P.abacus}"]`)
    await r.waitFor({ timeout: 10_000 })
    return r
  }
  const openCollectionCard = async (id) => {
    sp = await detailOf(app, win, ids.abacus, `Abacus ${t}`); watch(sp)
    await c2Resize(app, sp, 1280, 900)
    await addonsTab(sp)
    await collectionsView(sp)
    await openCollection(sp, id)
    await sp.locator(`[data-collection-subscribe="${id}"]`).click()
    await sp.locator('[data-collection-confirm]').waitFor()
    await waitUntil(async () => !(await sp.locator('[data-collection-confirm-go]').isDisabled()), 30_000)
  }
  const subWrites = async (id) => (await writes(app)).filter((w) => w.path === `/api/market/items/${id}/subscription` && w.method === 'PUT')
  try {
    // ── G1 (R2 P1-3): this device's choices can't be read, the account has no answer ──
    await freshHome(() => fs.writeFileSync(path.join(home, 'addon-data-access.json'), '{ "v": 1, "choices": { broken'))
    let r = await openCard(ids.reader)
    check('G1 card: the row is "Your call", unticked', await r.getAttribute('data-addon-data-on') === 'undecided' && !(await r.locator('input[type="checkbox"]').isChecked()) && await r.locator('[data-addon-data-undecided]').count() === 1, `${await r.getAttribute('data-addon-data-on')}`)
    await shot(sp, 'g1-card-undecided')
    await sp.locator('[data-addon-confirm-go]').click()
    check('G1 subscribed and installed', await waitUntil(async () => (await installedHere(win)).includes(M(ids.reader)), 60_000))
    const g1 = await subWrites(ids.reader)
    check('G1 the subscribe PUT carries no choice', g1.length === 1 && g1[0].body === null, JSON.stringify(g1))
    check('G1 the account has no answer for it', same((await cell(ids.reader)) ?? {}, {}), JSON.stringify(await cell(ids.reader)))
    check('G1 the unreadable file is left as it was', fs.readFileSync(file(), 'utf8') === '{ "v": 1, "choices": { broken')
    await close()
    await api('lin', 'DELETE', `/market/items/${ids.reader}/subscription`)

    // ── G2 (R2 P0-4): "yes" kept here, the file can't be written ──
    await freshHome(() => {
      fs.writeFileSync(path.join(home, 'addon-data-access.json'), JSON.stringify({ v: 1, choices: { [M(ids.reader)]: { [P.abacus]: true } } }, null, 2))
    })
    r = await openCard(ids.reader)
    const releaseG2 = blockGrantSave(file())
    try {
      check('G2 card: starts from this device\'s "yes"', await r.getAttribute('data-addon-data-on') === 'on')
      await r.locator('input[type="checkbox"]').click()
      await sp.locator('[data-addon-confirm-go]').click()
      const note = sp.locator('[data-addon-confirm] [data-addon-confirm-note="error"]')
      check('G2 the card says the "no" could not be kept, and stays', await waitUntil(async () => await note.count() === 1, 30_000), await note.count() ? await note.innerText() : '(no error note)')
      if (await note.count()) console.log('G2 note:', await note.innerText())
      await shot(sp, 'g2-card-not-saved')
      await sp.waitForTimeout(3000)
      check('G2 not installed', !(await installedHere(win)).includes(M(ids.reader)))
      check('G2 not subscribed', !(await subscribedIds()).includes(ids.reader))
      check('G2 the file still says "yes" (nothing else wrote it)', same(fileChoices()?.[M(ids.reader)], { [P.abacus]: true }), JSON.stringify(fileChoices()))
    } finally { releaseG2() }
    await close()
    await api('lin', 'DELETE', `/market/items/${ids.reader}/subscription`)

    // ── G3 (R2 P1-2): "no" here, the account subscribes with no answer ──
    check('(G3 account: subscribed to the reader, no answer)', (await api('lin', 'PUT', `/market/items/${ids.reader}/subscription`, { dataAccess: {} })).status === 200 && same(await cell(ids.reader), {}))
    await freshHome(() => fs.writeFileSync(path.join(home, 'addon-data-access.json'), JSON.stringify({ v: 1, choices: { [M(ids.reader)]: { [P.abacus]: false } } }, null, 2)))
    await close()
    ;({ app, win } = await c2Launch(home, stub.url, logs)); watch(win)
    check('G3 restored here', await waitUntil(async () => (await installedHere(win)).includes(M(ids.reader)), 90_000))
    await settle(app, win)
    check('G3 this device\'s "no" stays (not cleared to no answer)', same(fileChoices()?.[M(ids.reader)], { [P.abacus]: false }), JSON.stringify(fileChoices()))
    await close()
    await api('lin', 'DELETE', `/market/items/${ids.reader}/subscription`)

    // ── G4 (R2 P1-4): the PUT with the card's choice fails after the one click ──
    await freshHome()
    await openCollectionCard(ids.k4)
    await sp.locator(`[data-collection-confirm] [data-addon-data-row="${P.abacus}"] input[type="checkbox"]`).click()
    const grantPath = `/api/market/items/${ids.readerB}/subscription`
    await inject({ method: 'PUT', path: grantPath, status: 503, left: 1 })
    await sp.locator('[data-collection-confirm-go]').click()
    check('G4 done; installed', await waitUntil(async () => await sp.locator('[data-collection-confirm-done]').count() === 1 && (await installedHere(win)).includes(M(ids.readerB)), 60_000))
    check('G4 "no" kept here', same(fileChoices()?.[M(ids.readerB)], { [P.abacus]: false }), JSON.stringify(fileChoices()))
    check('G4 the grant PUT received the injected 503 exactly once', (await calls(app)).filter((c) => c === `PUT ${grantPath} 503*`).length === 1)
    check('G4 the account did not get it (the PUT failed)', same((await cell(ids.readerB)) ?? {}, {}), JSON.stringify(await cell(ids.readerB)))
    await close()
    ;({ app, win } = await c2Launch(home, stub.url, logs)); watch(win)
    const caps = (await api('lin', 'GET', '/market/subscriptions')).json?.caps
    const modern = Array.isArray(caps) && caps.includes('grant-patch')
    if (modern) {
      await settle(app, win)
      const slug = M(ids.readerB)
      const review = () => Object.values(JSON.parse(fs.readFileSync(file(), 'utf8')).records || {}).some((row) => row[slug]?.[P.abacus]?.state === 'review')
      check('G4 missing instance becomes review after restart without a PUT', review() && !(await subWrites(ids.readerB)).length)
      await win.evaluate((tab) => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab, nonce: Date.now() } }), `fplugin:${M(ids.abacus)}`)
      const selector = `[data-addon-data="${slug}"][data-addon-data-state="review"]`
      let settings
      await waitUntil(async () => {
        for (const w of app.windows()) if (await w.locator(selector).count()) { settings = w; return true }
        return false
      }, 20_000)
      check('G4 Settings has both decisions', !!settings && await settings.locator(selector + ' [data-grant-allow], ' + selector + ' [data-grant-deny]').count() === 2)
      if (settings) {
        await settings.locator(selector).scrollIntoViewIfNeeded()
        await shot(settings, 'g4-review-settings')
      }
      sp = await installedTab(app, win)
      const action = sp.locator(`[data-grant-confirm="${ids.readerB}"]`)
      await action.waitFor({ timeout: 15_000 })
      check('G4 subscribed list asks for a decision', await sp.locator(`[data-grant-review="${ids.readerB}"]`).count() === 1)
      await action.scrollIntoViewIfNeeded()
      await shot(sp, 'g4-review-list')
      await action.click()
      await sp.locator('[data-addon-confirm-go="install"]').click()
      check('G4 explicit confirmation settles', await waitUntil(async () => !review() && same(await cell(ids.readerB), { [ids.abacus]: false }), 20_000))
      const body = JSON.parse((await subWrites(ids.readerB))[0]?.body || '{}')
      check('G4 confirmed against displayed instance', !!body.expect?.subscriptionId && body.ifSubscribed === true && body.dataAccessPatch?.[ids.abacus] === false)
    } else {
      check('G4 next start: the account has "no"', await waitUntil(async () => same(await cell(ids.readerB), { [ids.abacus]: false }), 60_000), JSON.stringify(await cell(ids.readerB)))
    }
    await close()

    // ── G6 (R2 P0-4, collection): "yes" kept here for a collection's add-on, the file can't be written ──
    await freshHome(() => {
      fs.writeFileSync(path.join(home, 'addon-data-access.json'), JSON.stringify({ v: 1, choices: { [M(ids.readerD)]: { [P.abacus]: true } } }, null, 2))
    })
    await openCollectionCard(ids.k6)
    const releaseG6 = blockGrantSave(file())
    try {
      const r6 = sp.locator(`[data-collection-confirm] [data-addon-data-row="${P.abacus}"]`)
      check('G6 card: starts from this device\'s "yes"', await r6.getAttribute('data-addon-data-on') === 'on', `${await r6.getAttribute('data-addon-data-on')}`)
      await r6.locator('input[type="checkbox"]').click()
      await sp.locator('[data-collection-confirm-go]').click()
      check('G6 done', await waitUntil(async () => await sp.locator('[data-collection-confirm-done]').count() === 1, 60_000))
      const out6 = await sp.locator(`[data-collection-confirm-entry="${ids.readerD}"]`).getAttribute('data-collection-confirm-outcome')
      check('G6 the card says it was subscribed but not installed here', out6 === 'dataNotSaved', String(out6))
      console.log('G6 row:', await sp.locator(`[data-collection-confirm-entry="${ids.readerD}"]`).innerText())
      await shot(sp, 'g6-collection-not-saved')
      await sp.waitForTimeout(3000)
      check('G6 not installed', !(await installedHere(win)).includes(M(ids.readerD)))
      check('G6 subscribed, no grant PUT after failed commit', (await subWrites(ids.readerD)).length === 0 && same(await cell(ids.readerD), {}), JSON.stringify(await cell(ids.readerD)))
      check('G6 the file still says "yes" (nothing else wrote it)', same(fileChoices()?.[M(ids.readerD)], { [P.abacus]: true }), JSON.stringify(fileChoices()))
    } finally { releaseG6() }
    await close()
    ;({ app, win } = await c2Launch(home, stub.url, logs)); watch(win)
    await settle(app, win)
    check('G6 next start: failed denial requires manual installation', !(await installedHere(win)).includes(M(ids.readerD)) &&
      await win.evaluate((id) => Object.keys(localStorage).some(k => k.startsWith('forsion.addon.manual-install.') && k.includes(id)), ids.readerD))
    check('G6 next start: no invented decision', same(fileChoices()?.[M(ids.readerD)], { [P.abacus]: true }), JSON.stringify(fileChoices()))
    await close()

    // ── G5 (R3 P1-4): the bit can't be read right before the one click ──
    await freshHome()
    await openCollectionCard(ids.k5)
    await inject({ method: 'GET', path: '/api/market/mine', status: 503, left: -1 })
    await sp.locator('[data-collection-confirm-go]').click()
    const err5 = sp.locator('[data-collection-confirm] [data-addon-confirm-note="error"]')
    check('G5 the card says why and stays', await waitUntil(async () => await err5.count() === 1, 30_000), await err5.count() ? await err5.innerText() : '(no error note)')
    if (await err5.count()) await shot(sp, 'g5-collection-skip-unknown')
    await sp.waitForTimeout(2000)
    let w5 = (await writes(app)).filter((w) => /\/collections\/[^/]+\/subscribe$/.test(w.path))
    check('G5 no one click was sent', w5.length === 0, JSON.stringify(w5))
    check('G5 the account check received the injected 503', (await calls(app)).includes('GET /api/market/mine 503*'))
    check('G5 nothing of it subscribed', !(await subscribedIds()).some((x) => x === ids.readerC || x === ids.own))
    await unInject()
    if (await sp.locator('[data-collection-confirm-done]').count()) throw new Error('G5: the one click already ran the old way; nothing to try again')
    await sp.locator('[data-collection-confirm-go]').click()
    check('G5 again: done', await waitUntil(async () => await sp.locator('[data-collection-confirm-done]').count() === 1, 60_000))
    w5 = (await writes(app)).filter((w) => /\/collections\/[^/]+\/subscribe$/.test(w.path))
    check('G5 again: one click with the skip list', w5.length === 1 && same(bodyOf(w5[0]), { skip: [ids.own] }), JSON.stringify(w5.map((w) => w.body)))
    check('G5 your own one never subscribed', !(await subscribedIds()).includes(ids.own))
    check('no page errors', errors.length === 0, errors.join(' | '))
  } catch (e) {
    failed++
    console.error('FAIL ', e?.stack || e)
    console.error(logs.slice(-30).join(''))
    if (sp) await sp.screenshot({ path: path.join(OUT, `${LANG}-${MODE}-f1-FAIL.png`) }).catch(() => {})
  } finally {
    await close()
    await stub.close?.()
    for (const k of ['reader', 'readerB', 'readerC', 'readerD', 'own']) await api('lin', 'DELETE', `/market/items/${ids[k]}/subscription`).catch(() => {})
    for (const k of ['k4', 'k5', 'k6']) await api('lin', 'DELETE', `/market/collections/${ids[k]}/subscription`).catch(() => {})
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  if (failed) console.log('temp homes kept:', homes.join(' '))
  else for (const h of homes) for (const d of [h, `${h}-workspace`]) fs.rmSync(d, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

// ───────────────────────── B1: Store reinstall of a locally adapted add-on (--reinstall) ─────────────────────────
// Needs ids-c2.json (seed-c2.mjs). Signed in as lin, "Plugin add-ons" on. Installs "Tally" and "Tally extra" through the
// real Store IPC, then forges what step 6 ("Let Tangu adapt") leaves after a swap, without a model: a swapped job in
// <home>/addon-rebase/<job> (backup = the Store copy, copy = the adapted copy, its local records before the swap) and the
// adapted copy in the plugin folder (one changed file + one file only it has). Next launch:
//   badge "Adapted here" → Store › Tally extra › Reinstall → the adapted copy is kept in a new job's backup, the folder is
//   exactly the Store package (the extra file is gone), the notice says so, the pre-swap local records are written back →
//   Settings › Tally › the add-on's row: no badge, "Undo reinstall" → the adapted copy is back (badge again, records back).
// Screenshots: <out>/<lang>-<mode>-b1-*.png. Against a build without the fix the same run goes red (kept / clean / undo).
const G6_MODE = flag('release-stuck')
const B1_MODE = flag('reinstall') || G6_MODE
const B1T = LANG === 'en'
  ? { reinstall: 'Reinstall', kept: 'Undo reinstall', adapted: 'Adapted here' }
  : { reinstall: '重新安装', kept: '退回重装前', adapted: '本机适配过' }

/** ft1 of a folder (desktop/electron/addonDigest.ts, bundled on the fly; the same code the app runs). */
function ft1() {
  const out = path.join(os.tmpdir(), `b1-addon-digest-${process.pid}.cjs`)
  require(path.join(APP, 'node_modules/esbuild')).buildSync({ entryPoints: [path.join(APP, 'electron/addonDigest.ts')], outfile: out, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' })
  try { return require(out) } finally { fs.rmSync(out, { force: true }) }
}
/** path → content of every file in a folder (to compare folders file by file). */
function treeOf(dir) {
  const out = {}
  const walk = (d, rel) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n), r = rel ? `${rel}/${n}` : n; if (fs.statSync(p).isDirectory()) walk(p, r); else out[r] = fs.readFileSync(p, 'utf8') } }
  walk(dir, '')
  return out
}
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())

async function runB1() {
  fs.mkdirSync(OUT, { recursive: true })
  const C2x = read('ids-c2.json')
  if ((await (await fetch(`${SERVER}/api/features`)).json()).market_addons !== true) throw new Error('the server switch must be on')
  const { addonFolderDigest } = ft1()
  const stub = await startStubEngine({ models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const homes = [], logs = [], errors = []
  let app = null
  const watch = (w) => w.on('pageerror', (e) => errors.push(String(e?.message || e)))
  const mainOf = async (a) => a.windows().find((w) => !w.url().includes('window=')) || a.firstWindow()
  const shot = async (page, name) => { const f = path.join(OUT, `${LANG}-${MODE}-b1-${name}.png`); await page.waitForTimeout(400); await page.screenshot({ path: f }); console.log('shot', f) }
  try {
    const home = c2Home(stub.url); homes.push(home)
    const addon = `market-${C2x.extra}`
    const folder = path.join(home, 'plugins', addon)
    const okKey = `forsion.pluginAddons.samplesOk.v1.${addon}`
    // 1) install Tally + Tally extra through the Store's own IPC
    ;({ app } = await c2Launch(home, stub.url, logs))
    let win = await mainOf(app)
    await settle(app, win)
    for (const id of [C2x.tally, C2x.extra]) await win.evaluate((x) => window.tangu.marketInstall(x), id)
    check('installed Tally and Tally extra', (await installedHere(win)).includes(addon) && (await installedHere(win)).includes(`market-${C2x.tally}`))
    await app.close(); app = null
    // 2) forge step 6's swap: backup = the Store copy, copy = adapted, the folder = adapted
    const store = treeOf(folder)
    const job = require('crypto').randomBytes(8).toString('hex')
    const jd = path.join(home, 'addon-rebase', job)
    fs.cpSync(folder, path.join(jd, 'backup'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'main.js'), `${store['main.js']}\ns.adaptedHere = 1\n`)
    fs.writeFileSync(path.join(folder, 'adapted-helper.js'), '// only the adapted copy has this file\n')
    fs.cpSync(folder, path.join(jd, 'copy'), { recursive: true })
    const adapted = treeOf(folder)
    const m = JSON.parse(store['manifest.json'])
    const tallyDir = path.join(home, 'plugins', `market-${C2x.tally}`)
    const realDir = fs.realpathSync(folder)
    const swapAt = Date.now() - 60_000
    fs.writeFileSync(path.join(jd, 'records.json'), JSON.stringify({ [okKey]: null })) // before the swap: no record
    fs.writeFileSync(path.join(jd, 'job.json'), JSON.stringify({
      v: 1, id: job, addon: { id: addon, packageId: m.id, name: m.name, version: m.version }, source: { kind: 'market', dir: realDir, folder: addon },
      copyDir: path.join(jd, 'copy'), bases: [{ id: JSON.parse(fs.readFileSync(path.join(tallyDir, 'manifest.json'), 'utf8')).id, version: '1.2.0', dir: fs.realpathSync(tallyDir), digest: await addonFolderDigest(tallyDir) }],
      installedDigest: await addonFolderDigest(path.join(jd, 'backup')), reason: 'mismatch', createdAt: swapAt - 60_000, updatedAt: swapAt, phase: 'swapped',
      verify: { at: swapAt, copyDigest: await addonFolderDigest(folder), pass: true, problems: [], check: null, samples: { source: 'none', result: 'none' }, changes: { baseline: 'unknown', lost: [], demoted: [], added: [], retargeted: [], declarations: [], samplesChanged: 0 } },
      swap: { at: swapAt, storeOrigin: { version: m.version, digest: await addonFolderDigest(path.join(jd, 'backup')) } }, inbox: [],
    }, null, 2))
    if (G6_MODE) {
      // Same interruption as RBG1. The folder loads normally, but its digest cannot be computed.
      const file = path.join(jd, 'job.json')
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      raw.txn = { op: 'restore', at: Date.now() }
      fs.writeFileSync(file, JSON.stringify(raw))
      fs.symlinkSync(path.join(jd, 'backup'), path.join(folder, 'unreadable-link'))
    }
    // 3) next launch: "Adapted here"; the adapted state has a local record of its own
    ;({ app } = await c2Launch(home, stub.url, logs)); win = await mainOf(app); watch(win)
    await settle(app, win)
    const settingsAt = async () => {
      await win.evaluate((t) => window.tangu.openFloatingPanel({ id: 'settings', title: 'Settings', builtin: 'settings', params: { tab: t, nonce: Date.now() } }), `fplugin:market-${C2x.tally}`)
      let st = null
      await waitUntil(async () => { for (const w of app.windows()) if (w.url().includes('window=floating') && await w.locator(`[data-setting-anchor^="plugin-addon:"]`).count()) { st = w; return true } return false }, 20_000)
      if (st) { watch(st); await st.emulateMedia({ colorScheme: MODE }); await st.waitForTimeout(600) }
      return st
    }
    if (G6_MODE) {
      const st = await settingsAt()
      const button = st.locator(`[data-addon-rebase-release="${addon}"]`)
      await button.waitFor({ state: 'visible', timeout: 15_000 })
      const note = await st.locator(`[data-addon-rebase-stuck="${addon}"]`).innerText()
      check('the row explains the interruption in the UI language', note.includes(LANG === 'en' ? 'the original is still kept' : '原来那份一直留着'))
      check('the action is localized', (await button.innerText()).trim() === (LANG === 'en' ? 'Keep current copy' : '就用现在这份'))
      await button.scrollIntoViewIfNeeded()
      await shot(st, 'g6-stuck')
      await button.click()
      check('Settings → main window → release: dismissed, marker gone, backup kept', await waitUntil(async () => {
        const j = JSON.parse(fs.readFileSync(path.join(jd, 'job.json'), 'utf8'))
        return j.phase === 'dismissed' && !j.txn && fs.existsSync(path.join(jd, 'backup')) && !await button.count()
      }, 15_000))
    } else {
      const rA = JSON.stringify({ v: 1, base: JSON.parse(fs.readFileSync(path.join(tallyDir, 'manifest.json'), 'utf8')).id, versions: { [`${m.version}@1.2.0`]: { at: 1 } } })
      await win.evaluate(([k, v]) => localStorage.setItem(k, v), [okKey, rA])
      const sw0 = await win.evaluate((id) => window.tangu.addonsRebase.swapped().then((x) => x[id]), addon)
      check('before: the forged swap is "Adapted here"', sw0?.adapted === true && sw0?.jobId === job, JSON.stringify(sw0))
      let st = await settingsAt()
      check('before: the row says "Adapted here"', !!st && await waitUntil(async () => await st.locator(`[data-addon-rebase-adapted="${addon}"]`).count() === 1, 15_000))
      if (st) await shot(st, '1-before-settings')
      // 4) Store › Tally extra › Reinstall
      let sp = await detailOf(app, win, C2x.extra, 'Tally extra'); watch(sp)
      await c2Resize(app, sp, 1280, 900)
      const btn = sp.locator(`.mk-wide-btn[data-market-install="${C2x.extra}"]`)
      check('the Store offers "Reinstall"', (await btn.innerText()).trim() === B1T.reinstall, await btn.innerText())
      await shot(sp, '2-before-store')
      const jobsBefore = new Set(fs.readdirSync(path.join(home, 'addon-rebase')))
      await btn.click()
      const noticed = await waitUntil(async () => (await sp.locator('body').innerText()).includes(B1T.kept), 30_000)
      check('after reinstall: the notice says the adapted copy was kept and how to put it back', noticed)
      await shot(sp, '3-after-store')
      const fresh = fs.readdirSync(path.join(home, 'addon-rebase')).filter((n) => !jobsBefore.has(n) && /^[a-f0-9]{16}$/.test(n))
      const kept = fresh.map((n) => JSON.parse(fs.readFileSync(path.join(home, 'addon-rebase', n, 'job.json'), 'utf8'))).find((j) => j.origin === 'store-reinstall')
      check('kept: one new job holds the adapted copy as its backup', !!kept && same(treeOf(path.join(home, 'addon-rebase', kept.id, 'backup')), adapted), fresh.join(','))
      check('clean: the folder is exactly the Store package (the adapted-only file is gone)', same(treeOf(folder), store), Object.keys(treeOf(folder)).join(','))
      check('the folder\'s ft1 = the Store package\'s', (await addonFolderDigest(folder)) === (await addonFolderDigest(path.join(jd, 'backup'))))
      check('no stage folder left next to it', !fs.readdirSync(path.join(home, 'plugins')).some((n) => n.startsWith('.')))
      const recordsKept = kept ? JSON.parse(fs.readFileSync(path.join(home, 'addon-rebase', kept.id, 'records.json'), 'utf8')) : {}
      check('the local records of the adapted state went with the backup', recordsKept[okKey] === rA, JSON.stringify(recordsKept))
      check('the pre-swap local records are written back', await waitUntil(async () => (await win.evaluate((k) => localStorage.getItem(k), okKey)) === null, 10_000))
      check('the records are acknowledged after writeback', !!kept && await waitUntil(async () =>
        !(await win.evaluate(() => window.tangu.addonsRebase.pendingRecords())).some((p) => p.jobId === kept.id), 10_000))
      const sw1 = await win.evaluate((id) => window.tangu.addonsRebase.swapped().then((x) => x[id]), addon)
      check('"Adapted here" is gone; "Undo reinstall" is possible', sw1?.adapted === false && sw1?.reinstalled === true && sw1?.canRestore === true && !sw1?.storeOrigin, JSON.stringify(sw1))
      if (kept) {
        // Reopen the same committed job at both crash boundaries, before writeback and before acknowledgement.
        const file = path.join(home, 'addon-rebase', kept.id, 'job.json')
        const restartPending = async () => {
          await app.close(); app = null
          const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
          raw.pendingRecords = { records: { [okKey]: rA }, since: null }
          fs.writeFileSync(file, JSON.stringify(raw))
          ;({ app } = await c2Launch(home, stub.url, logs)); win = await mainOf(app); watch(win)
          await settle(app, win)
          check('startup acknowledged the pending records on disk', await waitUntil(async () =>
            !JSON.parse(fs.readFileSync(file, 'utf8')).pendingRecords, 10_000))
        }
        await restartPending()
        check('startup restored the pending record', await win.evaluate((k) => localStorage.getItem(k), okKey) === rA)
        await win.evaluate(([key, id]) => {
          localStorage.setItem(`forsion.pluginAddons.reinstalled.v1.${id}`, id)
          localStorage.removeItem(key) // a later user deletion must survive
        }, [okKey, kept.id])
        await restartPending()
        check('a receipt prevents replay over a later deletion', await win.evaluate((k) => localStorage.getItem(k), okKey) === null)
      }
      // 5) Settings › Tally › the row: "Undo reinstall"
      st = await settingsAt()
      const undo = st?.locator(`[data-addon-rebase-undo-reinstall="${addon}"]`)
      check('the row: no badge, "Undo reinstall"', !!st && await waitUntil(async () => await undo.count() === 1, 15_000) && await st.locator(`[data-addon-rebase-adapted="${addon}"]`).count() === 0)
      if (st) await shot(st, '4-after-settings')
      if (st && await undo.count()) {
        check('its label', (await undo.innerText()).trim() === B1T.kept)
        await undo.click()
        check('undo: the adapted copy is back', await waitUntil(async () => same(treeOf(folder), adapted), 30_000))
        check('undo: "Adapted here" again', await waitUntil(async () => (await win.evaluate((id) => window.tangu.addonsRebase.swapped().then((x) => x[id]?.adapted === true), addon)), 15_000))
        check('undo: the adapted state\'s local records are back', await waitUntil(async () => (await win.evaluate((k) => localStorage.getItem(k), okKey)) === rA, 10_000))
        st = await settingsAt()
        if (st) { await waitUntil(async () => await st.locator(`[data-addon-rebase-adapted="${addon}"]`).count() === 1, 10_000); await shot(st, '5-undone-settings') }
      }
    }
    check('no page errors', errors.length === 0, errors.join(' | '))
  } catch (e) {
    failed++
    console.error('FAIL ', e?.stack || e)
    console.error(logs.slice(-30).join(''))
  } finally {
    if (app) await app.close().catch(() => {})
    await stub.close?.()
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  if (failed) console.log('temp homes kept:', homes.join(' '))
  else for (const h of homes) for (const d of [h, `${h}-workspace`]) fs.rmSync(d, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

// ───────────────────────── G-ui ⑦: a main-process English original never reaches the toast (--keep-failed) ─────────────────────────
// Needs ids-c2.json (seed-c2.mjs). Signed in as lin, "Plugin add-ons" on. Installs "Tally" and "Tally extra" through the real
// Store IPC; then, closed, leaves an add-on job record that can't be read (whether the folder was ever swapped is not known)
// and a file in the add-on's folder that can't be read (the installed copy can't be fingerprinted, so no backup can be kept).
// Next launch: Store › Tally extra › Reinstall → the main process refuses with its English original (ADDON_KEEP_FAILED);
// the toast says in the UI language that nothing was reinstalled and the installed copy is unchanged, with no English
// original in it; the folder is untouched. Screenshot: <out>/<lang>-<mode>-g7-toast.png.
// Negative control: the same run against a build without the fix (--app=<that build>) shows the original (red).
const G7_MODE = flag('keep-failed')
const G7T = LANG === 'en'
  ? { reinstall: 'Reinstall', said: 'couldn’t keep a backup of the installed copy first, so nothing was reinstalled. The installed copy is unchanged' }
  : { reinstall: '重新安装', said: '没能先给装着的那份留一份底，所以没有重装。装着的那份原样没动' }
const G7_ORIGINAL = 'the installed copy could not be kept'

async function runG7() {
  fs.mkdirSync(OUT, { recursive: true })
  const C2x = read('ids-c2.json')
  if ((await (await fetch(`${SERVER}/api/features`)).json()).market_addons !== true) throw new Error('the server switch must be on')
  const stub = await startStubEngine({ models: [{ id: 'm1', name: 'Stub', provider: 'stub', contextWindow: 128_000, thinkingLevels: ['off'] }] })
  const homes = [], logs = [], errors = []
  let app = null
  let locked = null
  const watch = (w) => w.on('pageerror', (e) => errors.push(String(e?.message || e)))
  const mainOf = async (a) => a.windows().find((w) => !w.url().includes('window=')) || a.firstWindow()
  try {
    const home = c2Home(stub.url); homes.push(home)
    const addon = `market-${C2x.extra}`
    const folder = path.join(home, 'plugins', addon)
    ;({ app } = await c2Launch(home, stub.url, logs))
    let win = await mainOf(app)
    await settle(app, win)
    for (const id of [C2x.tally, C2x.extra]) await win.evaluate((x) => window.tangu.marketInstall(x), id)
    check('installed Tally and Tally extra', (await installedHere(win)).includes(addon) && (await installedHere(win)).includes(`market-${C2x.tally}`))
    await app.close(); app = null
    // an add-on job whose record can't be read, and a file the fingerprint can't read
    const jd = path.join(home, 'addon-rebase', require('crypto').randomBytes(8).toString('hex'))
    fs.mkdirSync(jd, { recursive: true })
    fs.writeFileSync(path.join(jd, 'job.json'), '{"v":1,')
    locked = path.join(folder, 'notes.txt')
    fs.writeFileSync(locked, 'kept as it is\n')
    fs.chmodSync(locked, 0o000)
    const before = fs.readdirSync(folder).filter((n) => n !== 'notes.txt').map((n) => [n, fs.readFileSync(path.join(folder, n), 'utf8')])
    ;({ app } = await c2Launch(home, stub.url, logs)); win = await mainOf(app); watch(win)
    await settle(app, win)
    const sp = await detailOf(app, win, C2x.extra, 'Tally extra'); watch(sp)
    await c2Resize(app, sp, 1280, 900)
    const btn = sp.locator(`.mk-wide-btn[data-market-install="${C2x.extra}"]`)
    check('the Store offers "Reinstall"', (await btn.innerText()).trim() === G7T.reinstall, await btn.innerText())
    await btn.click()
    let text = ''
    const said = await waitUntil(async () => { text = await sp.locator('body').innerText(); return text.includes(G7T.said) }, 30_000)
    check('the toast says it in the UI language: nothing reinstalled, the installed copy unchanged', said, said ? '' : text.slice(-600))
    check('no English original from the main process in it', !text.includes(G7_ORIGINAL) && !/install: /.test(text))
    if (LANG === 'zh') {
      const line = text.split('\n').find((l) => l.includes(G7T.said)) || ''
      check('the zh line has no English word (the add-on\'s name aside)', !/[A-Za-z]{4,}/.test(line.replaceAll('Tally extra', '')), line)
    } else check('the en toast has no Chinese', !CJK.test(text.split('\n').find((l) => l.includes(G7T.said)) || ''))
    const f = path.join(OUT, `${LANG}-${MODE}-g7-toast.png`); await sp.waitForTimeout(300); await sp.screenshot({ path: f }); console.log('shot', f)
    const after = fs.readdirSync(folder).filter((n) => n !== 'notes.txt').map((n) => [n, fs.readFileSync(path.join(folder, n), 'utf8')])
    check('the installed copy is untouched', JSON.stringify(after) === JSON.stringify(before) && fs.existsSync(locked))
    check('no page errors', errors.length === 0, errors.join(' | '))
  } catch (e) {
    failed++
    console.error('FAIL ', e?.stack || e)
    console.error(logs.slice(-30).join(''))
  } finally {
    if (app) await app.close().catch(() => {})
    await stub.close?.()
    if (locked) try { fs.chmodSync(locked, 0o644) } catch { /* gone */ }
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASS')
  if (failed) console.log('temp homes kept:', homes.join(' '))
  else for (const h of homes) for (const d of [h, `${h}-workspace`]) fs.rmSync(d, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}

if (G7_MODE) void runG7()
else if (F1_MODE) void runF1()
else if (C3_MODE) void runC3()
else if (B1_MODE) void runB1()
else if (C7_MODE) void runC7()
else if (C6_MODE) void runC6()
else if (C2_MODE) void runC2()
else void runC1()
