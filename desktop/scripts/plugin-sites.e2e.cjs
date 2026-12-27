/**
 * Plugin websites and video in the real app: the permission window, taking a site back, finding the video of a page whose
 * script fetches the address, the check window, playback of a file and of HLS that need the website's Referer, addresses
 * that expire, hosts that were not allowed. The website is made up and runs on this machine (scripts/lib/video-site.cjs).
 *   npm run build && node scripts/plugin-sites.e2e.cjs      SHOT_DIR=<dir> keeps the screenshots
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const electron = require('./lib/launch-electron.cjs')
const { startStubEngine } = require('./lib/stub-engine.cjs')
const { skipOnboarding } = require('./lib/skip-onboarding.cjs')
const { startVideoSite, siteQuestion, pressInQuestion, shootQuestion } = require('./lib/video-site.cjs')

const ID = 'sites-probe', MANIFEST = { id: ID, name: '网站探针', nameEn: 'Sites probe', version: '1.0.0', minAppVersion: '0.0.1', description: 'e2e probe', userSites: true }
const MAIN = `
window.__ps = { ctx, runs: {}, start(key, fn, arg) { const run = this.runs[key] = {}; Promise.resolve().then(() => fn(ctx, arg)).then((value) => { run.done = { value } }, (e) => { run.done = { error: e.name, code: e.code, hosts: e.hosts, host: e.host, status: e.status, message: e.message } }) } }
`
const ROOT = path.join(__dirname, '..'), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let passed = 0, failed = 0
const check = (name, ok, detail) => { if (ok) passed++; else failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  | ${detail}` : ''}`) }
async function until(what, predicate, ms = 15_000) {
  let last
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await Promise.resolve().then(predicate).catch((e) => { last = e; return null }); if (v) return v }
  throw new Error(`Timed out: ${what}${last ? ` (${String(last.message).slice(0, 300)})` : ''}`)
}
const shots = process.env.SHOT_DIR || path.join(os.tmpdir(), 'forsion-plugin-sites-shots')
fs.mkdirSync(shots, { recursive: true })

async function main() {
  const site = await startVideoSite({ seconds: 20 })
  const { at } = site, SHOWS = 'shows.sites.test', CDN = 'cdn.sites.test', OTHER = 'other.sites.test'
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-plugin-sites-')), userData = path.join(home, 'user-data'), vault = path.join(home, 'vault')
  let app, stub
  try {
    for (const dir of [vault, `${userData}-dev`]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(`${userData}-dev`, 'amadeus-config.dev.json'), JSON.stringify({ lastVault: vault, localVault: vault }))
    for (const id of [ID, 'no-sites-probe']) {
      const dir = path.join(home, 'plugins', id)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(id === ID ? MANIFEST : { ...MANIFEST, id, name: 'No sites', userSites: undefined }))
      fs.writeFileSync(path.join(dir, 'main.js'), id === ID ? MAIN : 'window.__none = { sites: typeof ctx.sites, player: typeof ctx.ui.mountVideoPlayer }')
    }
    stub = await startStubEngine()
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=zh-CN', ROOT], cwd: ROOT, env: { ...process.env, ...site.env, TANGU_HOME: home, TANGU_BACKEND_URL: stub.url } })
    const win = await app.firstWindow()
    win.on('pageerror', (e) => console.error('[pageerror]', String(e?.stack || e).slice(0, 400)))
    await win.waitForSelector('#root', { timeout: 40_000 })
    await skipOnboarding(win)
    await run({ app, win }).catch(async (e) => { failed++; console.error(e); await win.screenshot({ path: path.join(shots, 'stopped.png') }).catch(() => {}) })
  } finally {
    await app?.close().catch(() => {})
    await stub?.close?.()
    await site.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed ? 1 : 0

  async function run({ app, win }) {
    /** Runs `body` (a function of the plugin's ctx) without waiting, so a window can be answered meanwhile. */
    const start = (key, body, arg) => win.evaluate(({ key, body, arg }) => { window.__ps.start(key, (0, eval)(`(${body})`), arg) }, { key, body: String(body), arg })
    const done = (key, ms) => until(`${key} settles`, () => win.evaluate((k) => window.__ps.runs[k].done, key), ms)
    const call = async (key, body, arg, ms = 40_000) => { await start(key, body, arg); return done(key, ms) }
    const question = () => until('the permission window', () => siteQuestion(app))
    const gone = () => until('the permission window closes', async () => !(await siteQuestion(app)))
    /** The window ignores a press that comes within a moment of its appearing. */
    const press = async (...selectors) => { await sleep(600); for (const s of selectors) { if (!await pressInQuestion(app, s)) throw new Error(`nothing to press: ${s}`); await sleep(80) } }
    const YES = 'button[value=yes]', NO = 'button[value=no]'
    const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    const j = (v) => JSON.stringify(v)?.slice(0, 400)

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
    await until('the probe runs', () => win.evaluate(() => !!window.__ps), 40_000)

    // ── who gets it ──
    check('a plugin that says userSites gets ctx.sites and the player', await win.evaluate(() => !!window.__ps.ctx.sites && typeof window.__ps.ctx.ui.mountVideoPlayer === 'function'))
    const none = await until('the other plugin', () => win.evaluate(() => window.__none))
    check('a plugin that does not say so gets neither', none.sites === 'undefined' && none.player === 'undefined', j(none))

    // ── permission ──
    let from = site.log.length
    let r = await call('early', (c, u) => c.net.request(u), `${at('shows')}/search?wd=fog`)
    check('nothing is allowed at first, and the error names the host', r.code === 'net_domain_not_declared' && r.host === SHOWS, j(r))
    check('the website was not contacted', site.log.length === from)
    await start('ask', (c, h) => c.sites.request([{ host: h[0], reason: '搜索和选集' }, { host: h[1], reason: '<b>另一个</b>' }]), [SHOWS, OTHER])
    let q = await question()
    check('the window names the plugin and every host', q.text.includes(SHOWS) && q.text.includes(OTHER) && q.text.includes('网站探针') && q.text.includes('<b>另一个</b>'), q.text)
    await sleep(300); await shootQuestion(app, path.join(shots, 'ask-zh.png'))
    await press('li:nth-child(2) input', YES); await gone()
    r = await done('ask')
    check('only the ticked host is allowed', j(r.value) === j({ allowed: [SHOWS], refused: [OTHER] }), j(r))
    r = await call('again', (c, h) => c.sites.request(h), [SHOWS, OTHER], 5000)
    check('answered hosts are not asked about again', r.value?.allowed[0] === SHOWS, j(r))
    r = await call('search', (c, u) => c.net.request(u).then((x) => x.text()), `${at('shows')}/search?wd=fog`)
    check('an allowed website can be read', /晨雾邮局/.test(r.value || ''), j(r))
    r = await call('moved', (c, u) => c.net.request(u), `${at('shows')}/moved`)
    check('a redirect to a host that was not allowed stops there and names it', r.code === 'net_domain_not_declared' && r.host === 'moved.sites.test' && !site.hits('moved').length, j(r))

    // ── finding the video ──
    const find = (key, page, opts) => call(key, (c, a) => c.sites.findVideo(a.page, a.opts), { page: `${at('shows')}${page}`, opts })
    r = await find('mp4', '/play/1-mp4-1')
    const mp4 = r.value?.[0]
    check('the address a script fetched is found', mp4?.kind === 'file' && mp4.url.startsWith(`${at('cdn')}/clip.mp4`) && mp4.referer.startsWith(at('shows')), j(r))
    r = await find('hls', '/play/1-hls-1')
    const hls = r.value?.[0]
    check('an HLS playlist is found', hls?.kind === 'hls', j(r))
    r = await find('moved-page', '/moved')
    check('a page that redirects to a host that was not allowed is stopped', r.code === 'sites_not_allowed' && r.hosts?.[0] === 'moved.sites.test' && !site.hits('moved').length, j(r))
    r = await find('nosy', '/nosy', { timeoutMs: 4000 })
    check('a page without a video says so', r.code === 'sites_no_video', j(r))
    check('that page could not reach this computer or open a pop-up', !site.log.some((x) => x.path === '/inside' || x.path === '/popup'), j(site.log.slice(-4)))
    await start('stop', (c, u) => { const a = new AbortController(); setTimeout(() => a.abort(), 400); return c.sites.findVideo(u, { signal: a.signal }) }, `${at('shows')}/plain`)
    check('a search can be cancelled', (await done('stop')).error === 'AbortError')
    check('no hidden page is left', await until('pages close', async () => (await windows()) === 1).catch(() => false), String(await windows()))

    // ── playback ──
    const mount = (source, extra = {}) => win.evaluate(({ source, extra }) => {
      window.__player?.dispose()
      document.getElementById('probe-box')?.remove()
      const box = document.createElement('div')
      box.id = 'probe-box'
      box.style.cssText = 'position:fixed;left:220px;top:90px;width:860px;height:540px;z-index:99999;background:var(--bg)'
      document.body.append(box)
      const seen = window.__seen = { states: [], errors: [], next: false }
      window.__player = window.__ps.ctx.ui.mountVideoPlayer(box, { source, startAt: extra.startAt, ...(extra.next ? { next: { label: extra.next, run() { seen.next = true } } } : {}), onState: (s) => seen.states.push(s), ...(extra.silent ? {} : { onError: (e) => seen.errors.push(e) }) })
      if (extra.checkOpening) return window.__player.capture().then(() => null, (e) => e.code)
    }, { source, extra })
    const seen = () => win.evaluate(() => ({ ...window.__seen, now: window.__player.state() }))
    const playing = async (past, ms = 25_000) => {
      let last
      return until(`it plays past ${past}s`, async () => { last = await seen(); return last.now.phase === 'playing' && last.now.position > past && last }, ms).catch((e) => { throw new Error(`${e.message}: ${j({ now: last?.now, errors: last?.errors })}`) })
    }
    const broken = (ms = 30_000) => until('an error', async () => (await seen()).errors[0], ms)
    const captureError = () => win.evaluate(() => window.__player.capture().then(() => null, (e) => e.code))
    const checkFrame = async (kind, width, height, opts, expectColor = true) => {
      const frame = await win.evaluate(async (options) => {
        const at = document.querySelector('#probe-box video').currentTime
        const { bytes, mime, width, height, position } = await window.__player.capture(options)
        if (!(bytes instanceof Uint8Array) || mime !== 'image/jpeg' || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Expected JPEG bytes')
        const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }))
        try {
          const canvas = document.createElement('canvas')
          canvas.width = bitmap.width
          canvas.height = bitmap.height
          const context = canvas.getContext('2d')
          context.drawImage(bitmap, 0, 0)
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
          const hasColor = pixels.some((value, i) => i % 4 !== 3 && value > 16)
          return { width, height, decodedWidth: bitmap.width, decodedHeight: bitmap.height, position, at, hasColor }
        } finally { bitmap.close() }
      }, opts)
      check(`${kind} JPEG has the expected dimensions`, frame.width === width && frame.height === height && frame.decodedWidth === width && frame.decodedHeight === height, j(frame))
      check(`${kind} frame has the expected pixels and playback time`, frame.hasColor === expectColor && Math.abs(frame.position - frame.at) < 1 / 24, j(frame))
    }

    await mount({ found: mp4.id })
    let s = await broken()
    check('playing from a host that was not allowed says which one', s.reason === 'not-allowed' && s.hosts?.[0] === CDN, j(s))
    await start('ask-video', (c, h) => c.sites.request([h.cdn], { videosFrom: h.site }), { cdn: CDN, site: SHOWS })
    q = await question()
    await sleep(300); await shootQuestion(app, path.join(shots, 'ask-video-zh.png'))
    check('the video question offers to follow the website', q.text.includes(CDN) && q.text.includes(SHOWS), q.text)
    await press('input[name=follow]', YES); await gone()
    r = await done('ask-video')
    check('allowed', r.value?.allowed[0] === CDN, j(r))
    from = site.log.length
    const early = await mount({ found: mp4.id }, { startAt: 6, next: '下一集', checkOpening: true })
    check('capture before the first frame is unavailable', early === 'player_no_frame', early)
    s = await playing(7)
    check('a file plays from where it was left', s.states.find((x) => x.phase === 'playing').position >= 5.5 && Math.abs(s.now.duration - site.seconds) < 1, j(s.now))
    check('it is read by ranges, with the website as Referer', site.hits('cdn', from).every((x) => x.referer.startsWith(at('shows'))) && site.hits('cdn', from).some((x) => x.range), j(site.hits('cdn', from).slice(0, 2)))
    await checkFrame('File with maxWidth', 320, 180, { maxWidth: 320 })
    await sleep(500); await win.screenshot({ path: path.join(shots, 'player-mp4.png') })
    check('the page only holds a read handle', await win.evaluate(() => ((v) => v.length === 1 && v[0].src.startsWith('forsion-media:'))([...document.querySelectorAll('#probe-box video')])))
    await win.locator('#probe-box .plugin-video-next').click()
    check('the extra button runs', (await seen()).next === true)
    await win.evaluate(() => { window.__player.pause(); window.__player.seek(10.5) })
    await until('the black frame', () => win.evaluate(() => {
      const v = document.querySelector('#probe-box video')
      return v.paused && !v.seeking && Math.abs(v.currentTime - 10.5) < 1 / 24
    }))
    await checkFrame('Black file frame', 640, 360, undefined, false)
    await win.evaluate(() => { window.__player.seek(18.5); window.__player.play() })
    s = await until('it ends', async () => { const x = await seen(); return x.now.phase === 'ended' && x })
    check('the end is reported', s.now.position > 19, j(s.now))

    from = site.log.length
    // Hold a later segment so the whole clip cannot buffer before capture.
    let breakStream
    site.state.breakSegment = new Promise(resolve => { breakStream = resolve })
    await mount({ found: hls.id })
    s = await playing(1.5)
    check('HLS plays; following the website covers its segment host', site.hits('seg', from).length > 0 && s.now.duration > 19, j(s.now))
    check('there is a picture', (await win.evaluate(() => { const v = document.querySelector('#probe-box video'); return `${v.videoWidth}x${v.videoHeight}` })) === '640x360')
    await checkFrame('HLS', 640, 360)
    await win.evaluate(() => window.__player.seek(12)); await playing(12.5)
    check('seeking works', true)
    breakStream()
    s = await broken()
    site.state.breakSegment = null
    check('the stream broke after playback started', s.reason === 'network' && s.status === 503, j(s))
    check('capture after a stream failure is unavailable', await captureError() === 'player_no_frame')

    from = site.log.length
    r = await find('framed', '/framed')
    const framed = r.value?.[0]
    check('the player iframe loads on port 8443', site.hits('api', from).some((x) => x.path === '/player' && x.port === '8443'))
    check('findVideo finds the mislabeled playlist on port 8443', framed?.kind === 'hls' && framed.url.startsWith(`${at('cdn')}:8443/hls/index.m3u8?`), j(r))
    if (framed) {
      from = site.log.length
      await mount({ found: framed.id })
      s = await playing(1.5)
      check('the playlist and segments play on port 8443', s.now.duration > 19 &&
        site.hits('cdn', from).some((x) => x.port === '8443') && site.hits('seg', from).some((x) => x.port === '8443'), j(s.now))
    }

    // ── failures told apart ──
    site.state.ttlMs = 1500
    const stale = (await find('stale', '/play/1-hls-3')).value[0]
    site.state.ttlMs = 60_000
    await sleep(1600); await mount({ found: stale.id })
    s = await broken()
    check('an address that ran out: expired', s.reason === 'expired' && s.status === 403, j(s))
    const later = (await find('later', '/play/1-mp4-3')).value[0]
    site.state.down = true
    await mount({ found: later.id })
    s = await broken()
    check('a server that hangs up: network', s.reason === 'network', j(s))
    check('capture after a playback error is unavailable', await captureError() === 'player_no_frame')
    await mount({ found: later.id }, { silent: true })
    await until('the player says it itself', () => win.locator('#probe-box .plugin-video-note', { hasText: '网络' }).count(), 30_000)
    await win.screenshot({ path: path.join(shots, 'player-broken.png') })
    site.state.down = false
    await win.evaluate((id) => window.__player.update({ source: { found: id }, startAt: 3 }), later.id)
    s = await playing(3.5)
    check('naming the source again retries from startAt', s.now.position < 9, j(s.now))
    await checkFrame('Retried file', 640, 360)

    // ── the check window: what it leaves behind is used later and never shown to the plugin ──
    site.state.guard = true
    r = await find('guarded', '/play/1-mp4-5')
    check('a website that answers 403 asks for the user', r.code === 'sites_check_needed' && r.status === 403, j(r))
    await start('check', (c, u) => c.sites.openCheck(u), `${at('shows')}/search?wd=fog`)
    const checkWin = await until('the check window', async () => { for (const w of app.windows()) if (await w.locator('#human').count().catch(() => 0)) return w })
    const title = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))
    check('its title says which website and what to do', title.some((x) => x.includes(SHOWS) && x.includes('网站探针')), j(title))
    await checkWin.locator('#human').click()
    await until('the website lets the user in', () => checkWin.locator('.list').count())
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((w) => w.getTitle().includes('shows.sites.test')).close() })
    r = await done('check')
    check('it resolves when the user closes it', 'value' in r || !r.error, j(r))
    r = await call('after-check', (c, u) => c.net.request(u), `${at('shows')}/search?wd=fog`)
    check('later requests get through, without showing the cookie', r.value?.status === 200 && !/human/i.test(j(r.value.headers) || ''), j(r))
    r = await find('after-check-find', '/play/1-mp4-5')
    check('and so does findVideo', r.value?.[0]?.kind === 'file', j(r))
    site.state.guard = false

    // ── the user takes a site back while it plays ──
    r = await find('long', '/play/1-hls-4'); await mount({ found: r.value[0].id }); await playing(0.5)
    await win.evaluate(() => { document.getElementById('probe-box').style.transform = 'translateX(-3000px)' })
    await win.evaluate((id) => window.__ps.ctx.app.openSettings(`fplugin:${id}`), ID)
    const settings = await until('the websites in settings', async () => { for (const w of app.windows()) if (await w.locator('[data-plugin-sites]').count().catch(() => 0)) return w }, 25_000)
    const row = (host) => settings.locator(`[data-plugin-site="${host}"]`), state = (host) => row(host).getAttribute('data-state')
    check('settings list allowed and refused websites', (await state(SHOWS)) === 'allowed' && (await state(CDN)) === 'allowed' && (await state(OTHER)) === 'refused')
    await sleep(400); await settings.screenshot({ path: path.join(shots, 'settings-sites.png') })
    await win.evaluate(() => {
      const original = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function (done, ...args) {
        const release = new Promise(resolve => { window.__finishCapture = resolve })
        original.call(this, blob => release.then(() => done(blob)), ...args)
      }
      try {
        window.__pendingCapture = window.__player.capture().then(() => null, e => e.code)
      } finally { HTMLCanvasElement.prototype.toBlob = original }
      if (!window.__finishCapture) throw new Error('Capture did not reach the encoder')
      window.__buffered = document.querySelector('#probe-box video')
    })
    await row(CDN).locator('button').click(); await until('the row changes', async () => (await state(CDN)) === 'refused')
    await row(SHOWS).locator('button').click(); await until('the row changes', async () => (await state(SHOWS)) === 'refused')
    s = await broken()
    check('taking a site back cuts what is playing', s.reason === 'not-allowed', j(s))
    const pending = await win.evaluate(() => {
      window.__finishCapture()
      delete window.__finishCapture
      return window.__pendingCapture
    })
    check('revocation cancels a pending JPEG', pending === 'player_no_frame', pending)
    check('revocation clears and removes the video', await win.evaluate(() => {
      const v = window.__buffered
      delete window.__buffered
      return !v.isConnected && !v.hasAttribute('src') && v.readyState === 0
    }))
    check('capture of buffered video after revocation is unavailable', await captureError() === 'player_no_frame')
    r = await call('taken', (c, u) => c.net.request(u), `${at('shows')}/search?wd=fog`)
    check('and the next request', r.code === 'net_domain_not_declared', j(r))
    r = await call('forget', (c, h) => c.sites.forget([h]).then(() => c.sites.request([h])), SHOWS, 5000)
    check('the plugin cannot drop a refusal or ask about it again', r.value?.refused[0] === SHOWS, j(r))
    await row(SHOWS).locator('button').click(); await until('the row goes', async () => !(await row(SHOWS).count()))
    await start('ask-after', (c, h) => c.sites.request([h]), SHOWS); await question()
    check('forgetting it in settings lets the plugin ask again', true)

    // ── reloading the page while a question is open, dark and English ──
    await win.evaluate(() => { localStorage.setItem('tangu_locale', 'en'); localStorage.setItem('forsion_theme_pref', 'dark') })
    await win.reload({ waitUntil: 'domcontentloaded' })
    await gone(); check('a question goes away with the page that asked', true)
    await until('the probe runs again', () => win.evaluate(() => !!window.__ps), 40_000)
    await until('it is dark', () => win.evaluate(() => document.documentElement.dataset.mode === 'dark'))
    await sleep(500)
    await start('ask-en', (c, h) => c.sites.request([{ host: h, reason: 'Search and episodes' }]), SHOWS); q = await question()
    await sleep(300); await shootQuestion(app, path.join(shots, 'ask-en-dark.png'))
    check('the question speaks English', /Allow "Sites probe" to access/.test(q.text), q.text)
    await press(NO); await gone()
    check('"Don\'t allow" is an answer', (await done('ask-en')).value?.refused[0] === SHOWS)
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
