#!/usr/bin/env node
/**
 * Finger ink on a whiteboard in the real Android WebView: `PKG=com.forsion.tangu.nativepreview npm run emu:boardink`
 * (one booted emulator or device with a build whose WebView can be inspected; gestures go in through `adb shell input`).
 *
 * What a desktop Chromium cannot show (desktop: `check:boardfinger`, `check:boardphone`):
 *   B1  the ink is under the finger. The page runs at a CSS zoom of 1.15 and the emulator's WebView is older than
 *       `currentCSSZoom`, the case where the canvas used to stay uncorrected and ink landed 1.15 times further out.
 *       Judged on screen pixels: the box of what changed against the box the finger travelled.
 *   B2  every sample the page received is in the saved stroke, nothing cancelled it, and the board (400 strokes) was
 *       serialized once.
 *   B5  pen mode, turned on by a real stylus stroke: with the pen still picked, two fingers zoom the board, the content stays
 *       under them and nothing is drawn. (Forsion-Xuan newer than 0.2.5.)
 *   B6  opened again and again: the page slides in, and a board that comes up while it moves used to keep the place it had
 *       at that moment, so every touch landed up to a screen's width away. One stroke per visit, judged as in B1; the slip
 *       depends on timing (about half of the visits), hence five. (Forsion-Xuan newer than 0.2.5.)
 *   B3  strokes from the edge of the screen, where Android's gesture navigation reads Back (needs `navigation_mode` 2 and a
 *       build of Forsion-Xuan newer than 0.2.4, which marks the canvas `data-draws`):
 *       a  inside the stretch of the edge the app asks for: one whole stroke, on both sides;
 *       b  outside it (Android gives at most 200 dp an edge): the stroke is cut, what was written stays, so does the board;
 *       c  the same with the request and the gesture's progress kept from getting through, as on Android older than 10:
 *          also after a gesture that was abandoned, a swipe from the native top bar still leaves.
 *   B4  ways out: with the draw tool a swipe from the edge beside the tool island goes back, with the hand tool one from
 *       beside the canvas does, and the edge is given up with the tool, with the board and in the background.
 *
 * The backend is stubbed and no request reaches a server. The app opens its sign-in page in a browser tab while it has no
 * token; that tab is closed and never filled in. The fake token is removed at the end. One file is written to the local vault.
 */
const fs = require('node:fs')
const path = require('node:path')
const h = require('./lib/emu-cdp.cjs')

const PKG = process.env.PKG || 'com.forsion.tangu'
const ACTIVITY = `${PKG}/com.forsion.tangu.AppActivity`
const OUT = path.resolve(process.env.OUT || path.join(__dirname, '../outputs/board-ink-emu'))
const FILE = 'Emu ink.excalidraw.md'
const CLEAR = "(async () => { await Capacitor.Plugins.Preferences.remove({ key: 'forsion_token' }); return true })()"
fs.mkdirSync(OUT, { recursive: true })

function board(n) {
  const elements = Array.from({ length: n }, (_, i) => ({
    id: `seed${i}`, type: 'freedraw', x: 20 + (i % 6) * 58, y: 60 + Math.floor(i / 6) * 9, width: 54, height: 18, angle: 0, strokeColor: '#c8c8c8',
    backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null,
    roundness: null, seed: i + 1, version: 2, versionNonce: i + 7, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
    points: Array.from({ length: 60 }, (_, k) => [k * 0.9, Math.sin(k / 4 + i) * 9]), pressures: [], simulatePressure: true, index: null,
  }))
  const scene = { type: 'excalidraw', version: 2, source: 'check', elements, appState: { viewBackgroundColor: '#ffffff' }, files: {} }
  return `---\nexcalidraw-plugin: parsed\n---\n\n# Excalidraw Data\n\n## Drawing\n\`\`\`json\n${JSON.stringify(scene)}\n\`\`\`\n%%`
}

function stub(cdp) {
  const headers = [{ name: 'Content-Type', value: 'application/json' }, ...['Origin', 'Headers', 'Methods'].map((x) => ({ name: `Access-Control-Allow-${x}`, value: '*' }))]
  cdp.on('Fetch.requestPaused', (ev) => {
    const p = new URL(ev.request.url).pathname
    const json = (data) => cdp.send('Fetch.fulfillRequest', { requestId: ev.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify(data)).toString('base64') }).catch(() => {})
    if (ev.request.method === 'OPTIONS' || p.endsWith('/health')) return json({ ok: true })
    if (p.endsWith('/auth/me')) return json({ username: 'ink', id: 'ink' })
    if (p.endsWith('/agent/sessions')) return json({ sessions: [] })
    return cdp.send('Fetch.failRequest', { requestId: ev.requestId, errorReason: 'ConnectionRefused' }).catch(() => {})
  })
  return cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*api.forsion.net*', requestStage: 'Request' }] })
}

/** Raw screen: width, height, RGBA. */
function screen() {
  const b = h.adbBuffer('exec-out', 'screencap')
  const w = b.readUInt32LE(0), hgt = b.readUInt32LE(4)
  return { w, h: hgt, px: b.subarray(b.length - w * hgt * 4) }
}
/** The box of pixels that turned dark between two screens, inside rows y0..y1. */
function inkBox(a, b, y0, y1) {
  const box = { x0: Infinity, y0: Infinity, x1: -1, y1: -1 }
  for (let y = y0; y < y1; y++) for (let x = 0; x < a.w; x++) {
    const i = (y * a.w + x) * 4
    if (a.px[i] - b.px[i] < 90) continue
    if (x < box.x0) box.x0 = x
    if (x > box.x1) box.x1 = x
    if (y < box.y0) box.y0 = y
    if (y > box.y1) box.y1 = y
  }
  return box
}

async function main() {
  const start = () => h.adb('shell', 'am', 'start', '-n', ACTIVITY)
  const closeTab = () => { try { h.adb('shell', 'am', 'force-stop', 'com.android.chrome') } catch { /* no browser */ } }
  // A token left by an earlier run would go to the real server before the stub is in place.
  h.adb('shell', 'am', 'force-stop', PKG); start()
  const first = await h.connect(PKG)
  await h.pause(2500); await first.eval(CLEAR)
  h.adb('shell', 'am', 'force-stop', PKG); closeTab(); start()
  const cdp = await h.connect(PKG)
  await h.pause(4000); await stub(cdp); await cdp.send('Page.enable')
  const js = (s) => cdp.eval(s)
  let bad = 0
  const finish = () => { console.log(bad ? `\n${bad} failed` : '\nall passed'); process.exitCode = bad ? 1 : 0 }
  const check = (name, ok, detail) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  | ${detail}`) }
  try {
    await js(`(async () => {
      await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: 'e2e-board-ink.fake.token' })
      for (const [k, v] of Object.entries({ forsion_tangu_onboarding_done: '1', amadeus_vault_mode: 'local', forsion_default_space: 'amadeus', tangu_locale: 'zh', forsion_theme_pref: 'light' })) localStorage.setItem(k, v)
      localStorage.removeItem('amx.phonePen') // pen mode turned off by an earlier run: a stylus would not turn it on again
      for (const k of Object.keys(localStorage)) if (k.startsWith('amx.fileView.v1:')) localStorage.removeItem(k) // an earlier run left the board zoomed in
      await Capacitor.Plugins.Filesystem.writeFile({ path: ${JSON.stringify(`vault/${FILE}`)}, directory: 'DATA', data: ${JSON.stringify(board(400))}, encoding: 'utf8', recursive: true })
      return true })()`)
    await cdp.send('Page.reload'); await h.pause(5000); closeTab(); start(); await h.pause(1500)
    const up = async (expr, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (await js(`!!(${expr})`)) return true; await h.pause(250) } return false }
    /** From the list into the board. An updated build opens its release notes on top, and the list may be on Recent. */
    const open = async () => {
      let row
      for (let k = 0; k < 8 && !row; k++) {
        const seen = h.nodes(); const named = (re) => seen.find((x) => re.test(x.text || x['content-desc'] || ''))
        if (named(/^软件更新$/) && !named(/^主页$/)) h.key(4)
        else if (!(row = named(/^Emu ink/)) && named(/^文件夹$/)) h.tapNode(named(/^文件夹$/))
        if (!row) await h.pause(1200)
      }
      if (!row) throw new Error('the board is not in the list')
      h.tapNode(row)
      // The toolbar of the last visit stays in the page behind the list: the page has to have changed too.
      if (!(await up(`document.querySelector('.mb-shell').dataset.nav === 'detail' && document.querySelector('.amx-toolbar[data-phone] [data-tool="freedraw"]')`))) throw new Error('the whiteboard did not open')
      await h.pause(1200)
    }
    /** Picks a tool; returns its button. The toolbar is inside the canvas's own zoom correction: aim by what the
     *  accessibility tree says is on screen. */
    const pick = async (id) => {
      const at = `document.querySelector('.amx-toolbar [data-tool="${id}"]')`
      const label = await js(`${at}.getAttribute('aria-label')`)
      const tool = h.nodes().find((n) => (n.text || '') === label || (n['content-desc'] || '') === label)
      if (!tool) throw new Error(`no "${label}" on screen`)
      if (!(await js(`${at}.getAttribute('aria-pressed') === 'true'`))) h.tapNode(tool)
      if (!(await up(`${at}.getAttribute('aria-pressed') === 'true'`, 3000))) throw new Error(`the ${id} tool did not come on`)
      return tool
    }
    await open()
    await pick('freedraw')
    const env = await js(`JSON.stringify({ chrome: +navigator.userAgent.match(/Chrome\\/(\\d+)/)[1], zoom: getComputedStyle(document.body).zoom, penPatch: globalThis.__forsionPenPatch, currentCSSZoom: 'currentCSSZoom' in Element.prototype })`)
    console.log(`INFO  ${env}`)
    await js(`(() => {
      window.__ink = {}
      const bump = (k, n = 1) => { __ink[k] = (__ink[k] || 0) + n }
      for (const k of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) addEventListener(k, (e) => { if (e.pointerType === 'touch') { bump(k); if (k === 'pointermove') bump('samples', e.getCoalescedEvents().length || 1) } }, true)
      const stringify = JSON.stringify
      JSON.stringify = function (...a) { const out = stringify.apply(this, a); if (out && out.length > 200000) bump('serialized'); return out }
      return true })()`)
    // Picking the tool is saved too (it is in the file): that save has to be over, or it is counted into the first stroke.
    for (let seen = -1, quiet = 0, k = 0; quiet < 4 && k < 40; k++) {
      await h.pause(500)
      const n = await js('window.__ink.serialized || 0')
      quiet = n === seen ? quiet + 1 : 0; seen = n
    }
    const readStrokes = async () => JSON.parse(await js(`(async () => {
      const text = (await Capacitor.Plugins.Filesystem.readFile({ path: ${JSON.stringify(`vault/${FILE}`)}, directory: 'DATA', encoding: 'utf8' })).data
      return JSON.stringify(JSON.parse(text.match(/\`\`\`json\\n([\\s\\S]*?)\\n\`\`\`/)[1]).elements.filter((e) => e.type === 'freedraw' && !e.isDeleted && !e.id.startsWith('seed')).map((e) => e.points.length - 1)) })()`))
    /** The file is rewritten in place: a read that falls into a save finds no drawing in it yet. */
    const strokes = async () => { for (let k = 0; ; k++) { try { return await readStrokes() } catch (e) { if (k > 4) throw e; await h.pause(400) } } }
    let had = 0
    const swipe = async (x1, y1, x2, y2, ms) => {
      await js('(window.__ink = {}, true)')
      const before = screen()
      h.adb('shell', 'input', 'touchscreen', 'swipe', x1, y1, x2, y2, ms)
      await h.pause(250)
      const ev = JSON.parse(await js('JSON.stringify(window.__ink)')) // now: the save that follows serializes too
      const box = inkBox(before, screen(), 400, 1750)
      await h.pause(1700)
      const all = await strokes(); const added = all.slice(had); had = all.length
      return { box, added, ev }
    }
    const { w } = screen()
    const X = (f) => Math.round(w * f)
    // `ahead`: how far past the finger the ink may end. Android extends a fast swipe beyond its last point: up to 35 px measured at 150 ms.
    for (const [name, x1, y1, x2, y2, ms, ahead] of [['700 ms', X(0.18), 800, X(0.83), 900, 700, 24], ['150 ms', X(0.14), 1100, X(0.88), 1180, 150, 48]]) {
      const r = await swipe(x1, y1, x2, y2, ms)
      const off = [r.box.x0 - x1, r.box.y0 - y1, r.box.x1 - x2, r.box.y1 - y2]
      check(`B1 ink under the finger, ${name}`, off.every((d, i) => Math.abs(d) <= (i === 2 ? ahead : 24)), `finger (${x1},${y1})→(${x2},${y2}), ink (${r.box.x0},${r.box.y0})→(${r.box.x1},${r.box.y1}), off by ${off.join(' / ')} px`)
      check(`B2 one whole stroke, ${name}`, r.added.length === 1 && r.added[0] >= r.ev.samples && !r.ev.pointercancel && (r.ev.serialized || 0) <= 2, JSON.stringify({ ...r.ev, saved: r.added }))
    }
    h.screenshot(OUT, 'ink')

    h.adb('shell', 'input', 'stylus', 'swipe', X(0.3), 1300, X(0.6), 1340, 400)
    if (!(await up(`document.querySelector('.amx-boardhost[data-penbox]')`, 4000))) throw new Error('the stylus did not turn pen mode on')
    await h.pause(1700)
    const drawn = (await strokes()).length
    // The engine's own state, from the React tree: the phone shows no zoom value.
    const view = async () => JSON.parse(await js(`(() => {
      const el = document.querySelector('.excalidraw'); let f = el[Object.keys(el).find((k) => k.startsWith('__reactFiber'))]
      while (!(f.stateNode?.state && 'cursorButton' in f.stateNode.state)) f = f.return
      const st = f.stateNode.state
      return JSON.stringify({ x: st.scrollX, y: st.scrollY, z: st.zoom.value, left: st.offsetLeft, top: st.offsetTop, tool: st.activeTool.type, pen: st.penMode }) })()`))
    const under = (v, x, y) => [(x - v.left) / v.z - v.x, (y - v.top) / v.z - v.y]
    const slip = (v, held, x, y) => Math.hypot((held[0] + v.x) * v.z + v.left - x, (held[1] + v.y) * v.z + v.top - y)
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })
    const pair = (i) => [{ x: 170 - i * 5, y: 400, id: 1 }, { x: 230 + i * 5, y: 420, id: 2 }]
    const from = await view(); const held = under(from, 200, 410)
    await touch('touchStart', [pair(0)[0]]); await touch('touchStart', pair(0))
    let worst = 0
    for (let i = 1; i <= 16; i++) { await touch('touchMove', pair(i)); await h.pause(30); worst = Math.max(worst, slip(await view(), held, 200, 410)) }
    const to = await view()
    check('B5 two fingers zoom in pen mode with the pen picked', from.pen && from.tool === 'freedraw' && to.z > from.z * 1.8, `zoom ${from.z} → ${to.z.toFixed(2)}`)
    check('B5 the content stays under the fingers', worst < 3, `at most ${worst.toFixed(1)} px off`)
    await touch('touchEnd', []); await h.pause(1700)
    check('B5 nothing is drawn', (await strokes()).length === drawn, `${drawn} strokes before, ${(await strokes()).length} after`)
    h.screenshot(OUT, 'pinch')
    await js(`document.querySelector('[data-testid="board-fingerpan"]').click(), true`)
    if (!(await up(`!document.querySelector('.amx-boardhost[data-penbox]')`, 3000))) throw new Error('pen mode did not turn off')
    had = (await strokes()).length

    const page = () => js(`document.querySelector('.mb-shell').dataset.nav`)
    const slips = []
    for (let k = 0; k < 5; k++) {
      h.key(4)
      if (!(await up(`document.querySelector('.mb-shell').dataset.nav === 'list'`, 4000))) throw new Error('Back did not leave the board')
      await h.pause(700); await open(); await pick('freedraw'); await h.pause(1200)
      const [x1, y1, x2, y2] = [X(0.4), 900 + k * 90, X(0.7), 950 + k * 90]
      const { box } = await swipe(x1, y1, x2, y2, 400)
      if ((await page()) !== 'detail') throw new Error('the board was not on screen for the stroke')
      slips.push(box.x1 < 0 ? Infinity : Math.round(Math.hypot((box.x0 + box.x1 - x1 - x2) / 2, (box.y0 + box.y1 - y1 - y2) / 2)))
    }
    check('B6 the ink is under the finger each time the board is opened', slips.every((d) => d <= 16), `off by ${slips.map((d) => (d === Infinity ? 'no ink on screen' : `${d} px`)).join(' · ')}`)
    had = (await strokes()).length

    /** The stretches of the edges Android has taken off the back gesture, as it reports them: [left, top, right, bottom] in px. */
    const given = () => [...(h.adb('shell', 'dumpsys', 'window').match(/mSystemGestureExclusion=SkRegion\((.*)\)/)?.[1] ?? '').matchAll(/\((\d+),(\d+),(\d+),(\d+)\)/g)].map((m) => m.slice(1).map(Number))
    const settledGiven = async (want) => { let g; for (let k = 0; k < 12; k++) { g = given(); if (!!g.length === want) break; await h.pause(250) } return g }
    if (h.adb('shell', 'settings', 'get', 'secure', 'navigation_mode').trim() !== '2') throw new Error('B3 and B4 need gesture navigation: adb shell cmd overlay enable com.android.internal.systemui.navbar.gestural')
    if (!(await js(`!!document.querySelector('.amx-boardhost[data-draws]')`))) throw new Error('the canvas does not carry data-draws: this build has Forsion-Xuan 0.2.4 or older')

    const whole = (r) => r.added.length === 1 && r.added[0] >= r.ev.samples && r.ev.samples > 5 && !r.ev.pointercancel
    const cut = (r) => r.added.length === 1 && r.added[0] >= 1 && r.ev.pointercancel === 1
    const report = async (r) => JSON.stringify({ ...r.ev, saved: r.added, page: await page() })
    // The stretch follows the last stroke, so one a line lower or higher than it starts inside.
    let g = await settledGiven(true)
    if (!g.length) { check('B3a the edges are given to the canvas', false, 'none'); return finish() }
    const mid = () => Math.round((g[0][1] + g[0][3]) / 2)
    console.log(`INFO  edges given up: ${JSON.stringify(g)}`)
    for (const [side, x1, x2] of [['left', 15, X(0.65)], ['right', w - 15, X(0.35)]]) {
      const r = await swipe(x1, mid(), x2, mid() + 100, 600)
      check(`B3a a whole stroke from the ${side} edge`, whole(r) && (await page()) === 'detail', await report(r))
      g = await settledGiven(true)
    }
    const outside = () => (mid() > 1000 ? 500 : 1500) // 200 dp are 525 px on the 420 dpi emulator
    for (const [side, x1, x2] of [['left', 15, X(0.65)], ['right', w - 15, X(0.35)]]) {
      const y = outside()
      const r = await swipe(x1, y, x2, y + 60, 600)
      check(`B3b outside the stretch, ${side} edge: cut short, kept, still on the board`, cut(r) && (await page()) === 'detail', await report(r))
      g = await settledGiven(true)
    }
    h.screenshot(OUT, 'edges')

    // B4, first half: beside the tool island, with the draw tool on
    const beside = (await pick('freedraw')).rect.cy
    const leaves = async (name, x, y) => {
      await h.pause(600)
      h.adb('shell', 'input', 'touchscreen', 'swipe', x, y, X(0.65), y + 20, 400)
      const left = await up(`document.querySelector('.mb-shell').dataset.nav === 'list'`, 4000)
      check(name, left, `from (${x},${y}), page ${await page()}`)
      return left
    }
    if (await leaves('B4 draw tool: a swipe from beside the tool island goes back', 15, beside)) {
      const gone = await settledGiven(false)
      check('B4 the edges are taken back with the board', !gone.length, JSON.stringify(gone))
      await open(); await pick('freedraw')
    }
    g = await settledGiven(true)
    h.key(3); await h.pause(1500)
    const away = given(); // the launcher asks for stretches of its own
    start(); await h.pause(1500)
    const again = await settledGiven(true)
    check('B4 the edges are taken back in the background and asked for again on return', g.length > 0 && !away.some((r) => g.some((x) => `${x}` === `${r}`)) && again.length > 0, JSON.stringify({ g, away, again }))
    await pick('hand')
    const none = await settledGiven(false)
    check('B4 the edges are taken back with the hand tool', !none.length, JSON.stringify(none))
    if (await leaves('B4 hand tool: a swipe from the left edge goes back', 15, 1100)) await open()

    // B3c: nothing asked for, no progress reported. What is left is what every Android version has.
    await pick('freedraw')
    await js(`(() => { const b = window.androidBridge; const post = window.__post = b.postMessage, on = window.__on = b.onmessage
      b.postMessage = function (m) { try { const r = JSON.parse(m); if (r.pluginId === 'NativeBack' && r.methodName === 'edges') r.options = { left: [], right: [] }; return post.call(b, JSON.stringify(r)) } catch { return post.call(b, m) } }
      b.onmessage = function (ev) { try { const r = JSON.parse(ev.data); if (r.pluginId === 'NativeBack' && r.methodName === 'addListener' && r.data?.phase !== 'elsewhere') return } catch {} return on.call(this, ev) }
      Capacitor.Plugins.NativeBack.edges({}); return true })()`)
    had = (await strokes()).length
    const bare = await settledGiven(false)
    if (bare.length) throw new Error(`the edges are still given up: ${JSON.stringify(bare)}`)
    const old = await swipe(15, 1100, X(0.65), 1160, 600)
    check('B3c as on an old Android: cut short, kept, still on the board', cut(old) && (await page()) === 'detail', await report(old))
    const finger = (a, x, y) => h.adb('shell', 'input', 'motionevent', a, x, y)
    finger('DOWN', 5, 1300); for (const x of [40, 120, 260, 260, 120, 30, 5]) finger('MOVE', x, 1300)
    finger('UP', 5, 1300); await h.pause(500)
    check('B3c an abandoned gesture stays on the board', (await page()) === 'detail', await page())
    // The native capsule starts further in than the page's margin: this finger never reaches the page.
    const capsule = h.nodes().find((n) => /^nativeChrome\.(back|left|title)/.test((n['resource-id'] || '').replace(/^.*\//, '')))
    if (!capsule) throw new Error('no native top bar on screen')
    await leaves('B3c then a swipe from the native top bar goes back', capsule.rect.left + 12, capsule.rect.cy)
  } finally { await cdp.eval(CLEAR).catch(() => {}); closeTab() }
  finish()
}
main().then(() => process.exit()).catch((e) => { console.error(e); process.exit(1) })
