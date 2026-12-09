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

;(async () => {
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
})()
