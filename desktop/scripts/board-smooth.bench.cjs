// How smoothly a whiteboard writes, erases and scrolls while it saves to a slow (online) vault.
// Prints numbers and passes no judgement: they depend on the machine. Compare two builds on the same one.
//
//   HARNESS_URL=http://localhost:5173/harness.html node scripts/board-smooth.bench.cjs
//   CPU_RATE=4       processor slowdown (a mid-range tablet is about 4 times slower than a desktop)
//   NET_MS=250       delay of each vault read and write
//   SEEDS=600        strokes already on the board
//   ONLY=write,pan   run some of the scenarios
//   XUAN_ASSETS=dir  measure another build of Forsion-Xuan
//
// Every write is a pen stroke of 0.6 s followed by a pause of 0.9 s: the save starts 0.8 s after a lift, so its network
// answers arrive while the next stroke is being drawn.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const BASE = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const RATE = Number(process.env.CPU_RATE || 4)
const NET = Number(process.env.NET_MS || 250)
const SEEDS = Number(process.env.SEEDS || 600)
const FILE = 'Tablet.excalidraw.md'
const CANVAS = '.excalidraw canvas.excalidraw__canvas.interactive'

const seeds = (n) => Array.from({ length: n }, (_, i) => ({
  id: `seed${i}`, type: 'freedraw', x: 30 + (i % 20) * 36, y: 40 + Math.floor(i / 20) * 30, width: 30, height: 18, angle: 0, strokeColor: '#1e1e1e',
  backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null,
  roundness: null, seed: i + 1, version: 2, versionNonce: i + 7, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
  points: Array.from({ length: 60 }, (_, k) => [k * 0.5, Math.sin(k / 4 + i) * 9]), pressures: Array.from({ length: 60 }, () => 0.5), simulatePressure: false, index: null,
}))

async function open(browser, { paper = '' } = {}) {
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true })
  const p = await ctx.newPage()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.addInitScript(({ file, elements, paper }) => {
    const scene = { type: 'excalidraw', version: 2, source: 'bench', elements, appState: { viewBackgroundColor: 'transparent' }, files: {} }
    sessionStorage.setItem(file, `---\nexcalidraw-plugin: parsed\n${paper}---\n\n# Excalidraw Data\n\n## Drawing\n\`\`\`json\n${JSON.stringify(scene)}\n\`\`\`\n%%`)
  }, { file: FILE, elements: seeds(SEEDS), paper })
  const assets = process.env.XUAN_ASSETS && path.resolve(process.env.XUAN_ASSETS)
  if (assets) await p.route('**/excalidraw/*.js', (r) => {
    const name = path.basename(new URL(r.request().url()).pathname)
    let body = fs.readFileSync(path.join(assets, name), 'utf8')
    if (name === 'renderer.js') body = body.replace(/(ForsionXuanRenderer\s*=\s*\{\s*version:\s*)"[^"]+"/, `$1"${require('@forsion/xuan/manifest.json').version}"`)
    return r.fulfill({ body, contentType: 'application/javascript' })
  })
  await p.goto(`${BASE}?board-writing`, { timeout: 90_000 })
  await p.waitForSelector(CANVAS, { timeout: 60_000 })
  await p.waitForTimeout(1200)
  await p.evaluate(({ net, file }) => {
    const api = window.amadeus
    const wait = () => new Promise((r) => setTimeout(r, net))
    const perf = window.__perf = { gaps: [], io: [], tasks: [], last: performance.now(), json: 0 }
    // The online vault: every read is a response body parsed on this thread, and a write reads the file once more first.
    // Kept as plain strings: reading characters of a string that came out of sessionStorage is far slower than in the app.
    let body = JSON.stringify({ content: sessionStorage.getItem(file), seq: 1 })
    const get = async () => { await wait(); return new Response(body).json() }
    api.readDrawing = async () => { const f = await get(); perf.io.push(['read', performance.now()]); return { status: 'ok', path: file, source: f.content } }
    api.writeDrawing = async (_, source) => { await get(); await wait(); body = JSON.stringify({ content: source, seq: 1 }); perf.io.push(['write', performance.now()]); return { ok: true } }
    window.__file = () => JSON.parse(body).content
    for (const name of ['parse', 'stringify']) {
      const own = JSON[name]
      JSON[name] = function (...a) { const at = performance.now(); const out = own.apply(this, a); perf.json += performance.now() - at; return out }
    }
    new PerformanceObserver((l) => { for (const e of l.getEntries()) perf.tasks.push([e.startTime, e.duration]) }).observe({ entryTypes: ['longtask'] })
    const tick = (now) => { perf.gaps.push([now, now - perf.last]); perf.last = now; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  }, { net: NET, file: FILE })
  const cdp = await ctx.newCDPSession(p)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE })
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', {
    type, x, y, pointerType: 'pen', button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, force: 0.6,
  })
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  const now = () => p.evaluate(() => performance.now())
  return { p, cdp, pen, touch, now, errors, close: () => ctx.close() }
}

const quantile = (list, q) => { const s = [...list].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))] * 10) / 10 : NaN }
/** Frame gaps and long tasks inside the given [from, to] spans. */
const inside = (s, spans) => s.p.evaluate((spans) => {
  const { gaps, tasks, io, json } = window.__perf
  const within = (t) => spans.some(([a, b]) => t >= a && t <= b)
  return { gaps: gaps.filter(([t]) => within(t)).map((g) => g[1]), tasks: tasks.filter(([t, d]) => within(t) || within(t + d)).map((t) => t[1]), io: io.length, json }
}, spans)
const summary = ({ gaps, tasks, io, json }) => ({
  frames: gaps.length, median: quantile(gaps, 0.5), p95: quantile(gaps, 0.95), worst: quantile(gaps, 1), over50: gaps.filter((g) => g > 50).length, over100: gaps.filter((g) => g > 100).length,
  longest: Math.round(Math.max(0, ...tasks)), io, json: Math.round(json),
})

/** Move along a path on a clock, the way a hand does, whatever the page's frame rate is. */
async function along(send, ms, at) {
  const began = Date.now()
  for (let t = 0; t < ms; t = Date.now() - began) {
    await Promise.race([send(at(t / ms)), new Promise((r) => setTimeout(r, 30))])
    await new Promise((r) => setTimeout(r, 4))
  }
  await send(at(1))
}

async function strokes(s, tool, count = 6) {
  await s.p.locator(`.amx-toolbar [data-tool="${tool}"]`).first().click()
  await s.p.waitForTimeout(1500)
  const spans = []
  for (let n = 0; n < count; n++) {
    const y = 120 + n * 90
    const at = (k) => [200 + k * 420, y + Math.sin(k * 14) * 24]
    const from = await s.now()
    await s.pen('mousePressed', ...at(0))
    await along((q) => s.pen('mouseMoved', ...q), 600, at)
    await s.pen('mouseReleased', ...at(1))
    spans.push([from, await s.now()])
    await s.p.waitForTimeout(900)
  }
  return summary(await inside(s, spans))
}

async function pan(s) {
  await s.p.locator('.amx-toolbar [data-tool="hand"]').first().click()
  await s.p.waitForTimeout(1500)
  const spans = []
  for (let n = 0; n < 6; n++) {
    const up = n % 2 ? 1 : -1
    const at = (k) => [{ x: 600, y: 420 + up * (k - 0.5) * 420, id: 1 }]
    const from = await s.now()
    await s.touch('touchStart', at(0))
    await along((q) => s.touch('touchMove', q), 500, at)
    await s.touch('touchEnd', [])
    spans.push([from, await s.now()])
    await s.p.waitForTimeout(500)
  }
  return summary(await inside(s, spans))
}

const scenarios = {
  write: (b) => open(b).then(async (s) => [await strokes(s, 'freedraw'), s]),
  erase: (b) => open(b).then(async (s) => [await strokes(s, 'eraser'), s]),
  pan: (b) => open(b).then(async (s) => [await pan(s), s]),
  panPaper: (b) => open(b, { paper: 'forsion-paper: A4\nforsion-grid-h: 20\nforsion-grid-v: 20\n' }).then(async (s) => [await pan(s), s]),
}

async function main() {
  const only = (process.env.ONLY || Object.keys(scenarios).join()).split(',')
  const browser = await chromium.launch({ executablePath: findChromium(), args: process.env.SOFTWARE_GL ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] })
  // A pan moves the whole picture: next to nothing on a graphics chip, the dearest step of all in software.
  const gl = await browser.newPage()
  console.log('graphics ', await gl.evaluate(() => { const c = document.createElement('canvas').getContext('webgl'); const e = c?.getExtension('WEBGL_debug_renderer_info'); return e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown' }))
  await gl.close()
  const out = {}
  for (const name of only) {
    const [result, s] = await scenarios[name](browser)
    out[name] = result
    if (process.env.SHOT) await s.p.screenshot({ path: path.join(process.env.SHOT, `${name}.png`) })
    console.log(name.padEnd(9), JSON.stringify(result), s.errors.length ? `page errors: ${s.errors.slice(0, 2).join(' | ')}` : '')
    await s.close()
  }
  await browser.close()
  return out
}

module.exports = { open, strokes, pan, main, BASE }
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1) })
