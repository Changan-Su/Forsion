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
 *   B3  report only: a stroke starting 15 px from the left edge. With gesture navigation Android takes that touch for Back.
 *
 * The backend is stubbed and no request reaches a server. The app opens its sign-in page in a browser tab while it has no
 * token; that tab is closed and never filled in. The fake token is removed at the end. One file is written to the local vault.
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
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
  const b = execFileSync('adb', ['exec-out', 'screencap'], { maxBuffer: 64 * 1024 * 1024 })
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
  const check = (name, ok, detail) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  | ${detail}`) }
  try {
    await js(`(async () => {
      await Capacitor.Plugins.Preferences.set({ key: 'forsion_token', value: 'e2e-board-ink.fake.token' })
      for (const [k, v] of Object.entries({ forsion_tangu_onboarding_done: '1', amadeus_vault_mode: 'local', forsion_default_space: 'amadeus', tangu_locale: 'zh', forsion_theme_pref: 'light' })) localStorage.setItem(k, v)
      await Capacitor.Plugins.Filesystem.writeFile({ path: ${JSON.stringify(`vault/${FILE}`)}, directory: 'DATA', data: ${JSON.stringify(board(400))}, encoding: 'utf8', recursive: true })
      return true })()`)
    await cdp.send('Page.reload'); await h.pause(5000); closeTab(); start(); await h.pause(1500)
    // An updated build opens its release notes on top, and the list may be on Recent.
    let row
    for (let k = 0; k < 8 && !row; k++) {
      const seen = h.nodes(); const named = (re) => seen.find((x) => re.test(x.text || x['content-desc'] || ''))
      if (named(/^软件更新$/) && !named(/^主页$/)) h.key(4)
      else if (!(row = named(/^Emu ink/)) && named(/^文件夹$/)) h.tapNode(named(/^文件夹$/))
      if (!row) await h.pause(1200)
    }
    if (!row) throw new Error('the board is not in the list')
    h.tapNode(row)
    const up = async (expr, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (await js(`!!(${expr})`)) return true; await h.pause(250) } return false }
    if (!(await up(`document.querySelector('.amx-toolbar[data-phone] [data-tool="freedraw"]')`))) throw new Error('the whiteboard did not open')
    await h.pause(1200)
    // The toolbar is inside the canvas's own zoom correction: aim by what the accessibility tree says is on screen.
    const label = await js(`document.querySelector('.amx-toolbar [data-tool="freedraw"]').getAttribute('aria-label')`)
    const tool = h.nodes().find((n) => (n.text || '') === label || (n['content-desc'] || '') === label)
    if (!tool) throw new Error(`no "${label}" on screen`)
    h.tapNode(tool)
    if (!(await up(`document.querySelector('.amx-toolbar [data-tool="freedraw"]').getAttribute('aria-pressed') === 'true'`, 3000))) throw new Error('the draw tool did not come on')
    const env = await js(`JSON.stringify({ chrome: +navigator.userAgent.match(/Chrome\\/(\\d+)/)[1], zoom: getComputedStyle(document.body).zoom, penPatch: globalThis.__forsionPenPatch, currentCSSZoom: 'currentCSSZoom' in Element.prototype })`)
    console.log(`INFO  ${env}`)
    await js(`(() => {
      window.__ink = {}
      const bump = (k, n = 1) => { __ink[k] = (__ink[k] || 0) + n }
      for (const k of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) addEventListener(k, (e) => { if (e.pointerType === 'touch') { bump(k); if (k === 'pointermove') bump('samples', e.getCoalescedEvents().length || 1) } }, true)
      const stringify = JSON.stringify
      JSON.stringify = function (...a) { const out = stringify.apply(this, a); if (out && out.length > 200000) bump('serialized'); return out }
      return true })()`)
    const strokes = async () => JSON.parse(await js(`(async () => {
      const text = (await Capacitor.Plugins.Filesystem.readFile({ path: ${JSON.stringify(`vault/${FILE}`)}, directory: 'DATA', encoding: 'utf8' })).data
      return JSON.stringify(JSON.parse(text.match(/\`\`\`json\\n([\\s\\S]*?)\\n\`\`\`/)[1]).elements.filter((e) => e.type === 'freedraw' && !e.isDeleted && !e.id.startsWith('seed')).map((e) => e.points.length - 1)) })()`))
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
    for (const [name, x1, y1, x2, y2, ms] of [['700 ms', X(0.18), 800, X(0.83), 900, 700], ['150 ms', X(0.14), 1100, X(0.88), 1180, 150]]) {
      const r = await swipe(x1, y1, x2, y2, ms)
      const off = [r.box.x0 - x1, r.box.y0 - y1, r.box.x1 - x2, r.box.y1 - y2]
      check(`B1 ink under the finger, ${name}`, off.every((d) => Math.abs(d) <= 24), `finger (${x1},${y1})→(${x2},${y2}), ink (${r.box.x0},${r.box.y0})→(${r.box.x1},${r.box.y1}), off by ${off.join(' / ')} px`)
      check(`B2 one whole stroke, ${name}`, r.added.length === 1 && r.added[0] >= r.ev.samples && !r.ev.pointercancel && (r.ev.serialized || 0) <= 2, JSON.stringify({ ...r.ev, saved: r.added }))
    }
    h.screenshot(OUT, 'ink')
    const edge = await swipe(15, 1450, X(0.65), 1550, 600)
    console.log(`INFO  B3 from the left edge: ${JSON.stringify({ ...edge.ev, saved: edge.added, page: await js(`document.querySelector('.mb-shell').dataset.nav`) })}`)
  } finally { await cdp.eval(CLEAR).catch(() => {}); closeTab() }
  console.log(bad ? `\n${bad} failed` : '\nall passed')
  process.exit(bad ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
