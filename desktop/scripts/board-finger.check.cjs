// 手机上用手指在白板写字(harness ?board-writing = 真 ExcalidrawEmbed + 真 drawingStore,CDP 发真触摸)。
// 逻辑在 Forsion-Xuan 的 src/penInput.ts ⑤ 和 src/sceneEmit.ts;笔的那几条在 board-pen.check.cjs。
//
//   F1 丢点:一帧里连发好几下移动,每个采样都要留下。
//   F2 断笔:写开以后手掌落下 / 抬起,这一笔接着画完,视口不动。
//   F3 双指缩放:画笔工具下照样能缩放,先落的那根手指不留墨点,撤销里也没有多出一步,文件里不多元素(每次缩放都走这里)。
//   F9 先落的手指画的那一点已经存进文件(写到一半切去后台):再落第二根时要留删除标记,撤销里同样不多一步。
//   F4 整板序列化:400 笔的板子上写一笔、双指平移 30 帧,期间都不许逐帧序列化整块白板。
//   F5 停手后仍要核对一次盘面:外部写入盖掉的笔迹靠这一下补存。
//   F6 写到一半关掉白板,已经写的部分在盘上。
//   F8 抬手事件丢了:上一笔停在原处,后来的触摸不许一直被当成手掌。紧接着的那一笔被引擎用来收尾、写不出来(引擎原样),再下一笔要能写。
//   F10 白板尺寸不变、只是挪了位置(手机上页面靠 transform 滑进来、抽屉把主区推开):挪完的第一笔就要落在触点上,
//      手指、手写笔都量,没缩放和双指缩放之后各量一次。看的是画布上的像素,不看引擎自己报的位置。
//   F11 写到一半白板挪了位置(页面还没滑完就下笔):后半笔仍要跟着触点,抬手处有墨。
//   F7 笔画的压感取法和引擎原来一致(手指没有压感,不许改走笔的那套)。
//
// F1–F3 每次都另跑一遍原版引擎(node_modules 里没打补丁的那份),必须红,否则台架量不出补丁。
// F4 的那一半在 renderer.js:XUAN_ASSETS=<旧版 assets 目录> 跑一遍,F1–F4 都该红(0.2.5 及更早的 F10、F11 也该红)。
//
// 用法:npm run check:boardfinger;或 HARNESS_URL=… node scripts/board-finger.check.cjs
'use strict'
const path = require('node:path')
const fs = require('node:fs')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const BASE = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const ORIGINAL = path.join(__dirname, '../node_modules/@excalidraw/excalidraw/dist/obsidian/excalidraw.production.min.js')
const CANVAS = '.excalidraw canvas.excalidraw__canvas.interactive'
const FILE = 'Tablet.excalidraw.md'
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const PALM = { x: 330, y: 620, id: 2, radiusX: 28, radiusY: 34 }

function strokesOnBoard(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `seed${i}`, type: 'freedraw', x: 20 + (i % 6) * 58, y: 60 + Math.floor(i / 6) * 9, width: 54, height: 18, angle: 0, strokeColor: '#1e1e1e',
    backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null,
    roundness: null, seed: i + 1, version: 2, versionNonce: i + 7, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
    points: Array.from({ length: 60 }, (_, k) => [k * 0.9, Math.sin(k / 4 + i) * 9]), pressures: [], simulatePressure: true, index: null,
  }))
}

async function open(browser, { seeds = 0, original = false } = {}) {
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA })
  const p = await ctx.newPage()
  const errs = []
  p.on('pageerror', (e) => errs.push(e.message))
  await p.addInitScript(({ file, elements }) => {
    if (elements.length && !sessionStorage.getItem(file)) {
      const scene = { type: 'excalidraw', version: 2, source: 'check', elements, appState: { viewBackgroundColor: '#ffffff' }, files: {} }
      sessionStorage.setItem(file, `---\nexcalidraw-plugin: parsed\n---\n\n# Excalidraw Data\n\n## Drawing\n\`\`\`json\n${JSON.stringify(scene)}\n\`\`\`\n%%`)
    }
    // F8: the page never hears this lift. Registered before the board loads, so nothing in it does either.
    window.__touchIds = []
    window.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') window.__touchIds.push(e.pointerId) }, true)
    window.addEventListener('pointerup', (e) => { if (window.__dropUp && e.pointerType === 'touch') { window.__dropUp = false; e.stopImmediatePropagation() } }, true)
    // Whole-board serializations: anything this long is the scene.
    const stringify = JSON.stringify
    window.__serialized = 0
    JSON.stringify = function (...a) { const out = stringify.apply(this, a); if (out && out.length > 100_000) window.__serialized++; return out }
  }, { file: FILE, elements: strokesOnBoard(seeds) })
  const assets = process.env.XUAN_ASSETS && path.resolve(process.env.XUAN_ASSETS)
  if (assets) await p.route('**/excalidraw/*.js', (r) => {
    const name = path.basename(new URL(r.request().url()).pathname)
    let body = fs.readFileSync(path.join(assets, name), 'utf8')
    // 宿主只认版本号和自带清单一致的 renderer:另一个版本的构建不改这一处,白板不会出现,看起来像加载超时
    if (name === 'renderer.js') body = body.replace(/(ForsionXuanRenderer\s*=\s*\{\s*version:\s*)"[^"]+"/, `$1"${require('@forsion/xuan/manifest.json').version}"`)
    return r.fulfill({ body, contentType: 'application/javascript' })
  })
  if (original) await p.route('**/excalidraw/excalidraw.js', (r) => r.fulfill({ path: ORIGINAL, contentType: 'application/javascript' }))
  await p.goto(`${BASE}?board-writing`, { timeout: 90_000 }) // 机器忙时 vite 打开要半分钟以上
  await p.waitForSelector(CANVAS, { timeout: 30_000 })
  await p.waitForTimeout(900)
  await p.locator('.amx-toolbar[data-phone] [data-tool="freedraw"]').tap()
  await p.evaluate(() => { window.__touchIds = [] }) // 点工具那一下不算
  await p.waitForTimeout(250)
  const cdp = await ctx.newCDPSession(p)
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts })
  const frame = () => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())))
  /** 抬起一根手指,别的还按着。CDP 做不到(少报一个触点不会发 pointerup,touchEnd 是全部抬起),所以补发这一个事件。 */
  const lift = (nth) => p.evaluate(({ nth, canvas }) => {
    document.querySelector(canvas).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: window.__touchIds[nth], pointerType: 'touch', button: 0 }))
  }, { nth, canvas: CANVAS })
  /** The file as saved, without the strokes it started with. */
  const saved = async (wait = 1500) => {
    await p.waitForTimeout(wait)
    return p.evaluate((file) => {
      const m = (sessionStorage.getItem(file) || '').match(/```json\n([\s\S]*?)\n```/)
      return m ? JSON.parse(m[1]).elements.filter((e) => e.type === 'freedraw' && !e.isDeleted && !e.id.startsWith('seed')) : []
    }, FILE)
  }
  /** Deleted strokes still marked in the file. Without the mark, a sync merge brings the stroke back from another copy. */
  const tombstones = () => p.evaluate((file) => JSON.parse(sessionStorage.getItem(file).match(/```json\n([\s\S]*?)\n```/)[1])
    .elements.filter((e) => e.type === 'freedraw' && e.isDeleted).length, FILE)
  const undoable = () => p.evaluate(() => document.querySelector('.amx-vsa-undo button, [data-testid="button-undo"]')?.disabled === false)
  return { ctx, p, cdp, touch, frame, lift, saved, tombstones, undoable, errs, close: () => ctx.close() }
}

const at = (i) => ({ x: 80 + i * 6, y: 400 + Math.sin(i / 3) * 30, id: 1 })

const scenarios = {
  async F1(b, o) {
    const s = await open(b, o)
    await s.touch('touchStart', [at(0)])
    let sent = 0
    for (let f = 0; f < 24; f++) {
      await Promise.all([1, 2, 3, 4].map((k) => { sent++; return s.touch('touchMove', [at((f * 4 + k) / 2)]) }))
      await s.frame()
    }
    await s.touch('touchEnd', [])
    const [el, ...more] = await s.saved()
    const kept = el ? el.points.length - 1 : 0
    await s.close()
    return { ok: !!el && !more.length && kept >= sent, detail: `发 ${sent} 个采样,留下 ${kept}` }
  },
  async F2(b, o) {
    const s = await open(b, o)
    await s.touch('touchStart', [at(0)])
    for (let i = 1; i <= 40; i++) {
      if (i === 12) await s.touch('touchStart', [at(i), PALM])
      else await s.touch('touchMove', i > 12 && i < 26 ? [at(i), { ...PALM, x: PALM.x - i }] : [at(i)])
      if (i === 26) await s.lift(1) // 手掌抬起,手指接着写
      await s.frame()
    }
    await s.touch('touchEnd', [])
    const els = await s.saved()
    const width = els[0] ? Math.max(...els[0].points.map((q) => q[0])) : 0
    const stray = els[0]?.points.some((q) => Math.abs(els[0].y + q[1] - PALM.y) < 40)
    await s.close()
    return { ok: els.length === 1 && Math.abs(width - 240) < 4 && !stray, detail: `${els.length} 笔,宽 ${Math.round(width)}(应为 240),混进手掌的点:${!!stray}` }
  },
  async F3(b, o) {
    const s = await open(b, { ...o, seeds: 6 })
    const pixels = () => s.p.evaluate(() => document.querySelector('.excalidraw canvas.excalidraw__canvas.static').toDataURL())
    const before = await pixels()
    const two = (d) => [{ x: 160 - d, y: 420, id: 1 }, { x: 230 + d, y: 420, id: 2 }]
    await s.touch('touchStart', [two(0)[0]]); await s.frame()
    // 第二根手指晚来一会儿,前一根微微挪动:采样已经过 10 个,引擎只删不足 10 点的笔画
    for (let k = 1; k <= 14; k++) { await s.touch('touchMove', [two(k * 0.5)[0]]); await s.frame() }
    await s.touch('touchStart', two(7)); await s.frame()
    for (let i = 1; i <= 20; i++) { await s.touch('touchMove', two(7 + i * 4)); await s.frame() }
    await s.touch('touchEnd', [])
    const left = await s.saved()
    const undo = await s.undoable()
    const marks = await s.tombstones()
    const zoomed = before !== (await pixels())
    await s.close()
    return { ok: left.length === 0 && marks === 0 && zoomed && !undo, detail: `留下 ${left.length} 笔,删除标记 ${marks} 个,缩放生效:${zoomed},撤销可点:${undo}` }
  },
  async F9(b, o) {
    const s = await open(b, { ...o, seeds: 6 })
    const one = (k) => ({ x: 160 - k * 0.3, y: 420, id: 1 })
    await s.touch('touchStart', [one(0)]); await s.frame()
    for (let k = 1; k <= 20; k++) { await s.touch('touchMove', [one(k)]); await s.frame() }
    // 计时存盘等抬手;切到后台会当场写,这一点就先进了文件
    await s.p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState })
    const inFile = (await s.saved(2000)).length
    await s.touch('touchStart', [one(20), { x: 230, y: 420, id: 2 }]); await s.frame()
    for (let i = 1; i <= 12; i++) { await s.touch('touchMove', [{ x: 154 - i * 4, y: 420, id: 1 }, { x: 230 + i * 4, y: 420, id: 2 }]); await s.frame() }
    await s.touch('touchEnd', [])
    const left = (await s.saved()).length, marks = await s.tombstones(), undo = await s.undoable()
    await s.close()
    return { ok: inFile === 1 && left === 0 && marks === 1 && !undo, detail: `落第二指前文件里 ${inFile} 笔,之后 ${left} 笔、删除标记 ${marks} 个,撤销可点:${undo}` }
  },
  async F4(b, o) {
    const s = await open(b, { ...o, seeds: 400 })
    const count = () => s.p.evaluate(() => window.__serialized)
    const c0 = await count()
    await s.touch('touchStart', [at(0)])
    for (let i = 1; i <= 30; i++) { await s.touch('touchMove', [at(i)]); await s.frame() }
    const stroke = (await count()) - c0
    await s.touch('touchEnd', [])
    const kept = (await s.saved(1800)).length
    const two = (i) => [{ x: 120, y: 300 + i * 4, id: 1 }, { x: 270, y: 300 + i * 4, id: 2 }]
    await s.touch('touchStart', [two(0)[0]]); await s.touch('touchStart', two(0)); await s.frame()
    const c1 = await count()
    for (let i = 1; i <= 30; i++) { await s.touch('touchMove', two(i)); await s.frame() }
    const pan = (await count()) - c1
    await s.touch('touchEnd', [])
    await s.close()
    return { ok: stroke <= 2 && pan <= 2 && kept === 1, detail: `写一笔 30 帧序列化 ${stroke} 次,平移 30 帧 ${pan} 次;这一笔落盘:${kept === 1}` }
  },
  async F5(b, o) {
    const s = await open(b, { ...o, seeds: 400 })
    await s.touch('touchStart', [at(0)]); for (let i = 1; i <= 10; i++) { await s.touch('touchMove', [at(i)]); await s.frame() }
    await s.touch('touchEnd', []); await s.saved(1800)
    const c0 = await s.p.evaluate(() => window.__serialized)
    const two = (i) => [{ x: 120, y: 300 + i * 4, id: 1 }, { x: 270, y: 300 + i * 4, id: 2 }]
    await s.touch('touchStart', [two(0)[0]]); await s.touch('touchStart', two(0))
    for (let i = 1; i <= 8; i++) { await s.touch('touchMove', two(i)); await s.frame() }
    await s.touch('touchEnd', []); await s.p.waitForTimeout(900)
    const n = (await s.p.evaluate(() => window.__serialized)) - c0
    await s.close()
    return { ok: n >= 1 && n <= 4, detail: `平移停手后序列化 ${n} 次(1–4)` }
  },
  async F6(b, o) {
    const s = await open(b, o)
    await s.touch('touchStart', [at(0)])
    for (let i = 1; i <= 20; i++) { await s.touch('touchMove', [at(i)]); await s.frame() }
    await s.p.evaluate(() => window.closeBoard())
    const els = await s.saved(500)
    await s.close()
    return { ok: els.length === 1 && els[0].points.length >= 20, detail: `盘上 ${els.length} 笔,${els[0]?.points.length ?? 0} 点` }
  },
  async F7(b, o) {
    const s = await open(b, o)
    const out = []
    for (const [row, force] of [[0, 0.5], [1, 0.8]]) {
      const q = (i) => ({ x: 80 + i * 6, y: 300 + row * 80, id: 1, force: i ? 0.8 : force })
      await s.touch('touchStart', [q(0)])
      for (let i = 1; i <= 10; i++) { await s.touch('touchMove', [q(i)]); await s.frame() }
      await s.touch('touchEnd', []); await s.p.waitForTimeout(350)
    }
    for (const e of await s.saved()) out.push({ sim: e.simulatePressure, same: e.simulatePressure ? e.pressures.length === 0 : e.pressures.length === e.points.length })
    await s.close()
    return { ok: out.length === 2 && out[0].sim && !out[1].sim && out.every((x) => x.same), detail: JSON.stringify(out) }
  },
  async F8(b, o) {
    const s = await open(b, o)
    await s.p.evaluate(() => { window.__dropUp = true })
    const line = async (y) => {
      const q = (i) => ({ x: 80 + i * 6, y, id: 1 })
      await s.touch('touchStart', [q(0)])
      for (let i = 1; i <= 14; i++) { await s.touch('touchMove', [q(i)]); await s.frame() }
      await s.touch('touchEnd', []); await s.p.waitForTimeout(400)
    }
    await line(300); await line(420); await line(500)
    const els = await s.saved()
    await s.close()
    return { ok: els.length === 2 && els.every((e) => Math.abs(e.width - 84) < 3 && e.height < 3) && Math.abs(els[1].y - els[0].y - 200) < 3, detail: `三笔里留下 ${els.length} 笔(应为第 1、3 笔),${JSON.stringify(els.map((e) => [Math.round(e.width), Math.round(e.height)]))}` }
  },
  async F10(b, o) {
    const s = await open(b, o)
    const out = []
    /** 画布上多出来的墨迹的中心,屏幕坐标。 */
    const ink = () => s.p.evaluate(() => {
      const c = document.querySelector('.excalidraw canvas.excalidraw__canvas.static'), r = c.getBoundingClientRect(), k = c.width / r.width
      const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      const seen = window.__inkSeen || [], now = []
      let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1
      for (let i = 0; i < px.length; i += 4) {
        const dark = px[i + 3] > 128 && px[i] < 110; now.push(dark)
        if (!dark || seen[i / 4]) continue
        const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width)
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
      }
      window.__inkSeen = now
      return x1 < 0 ? null : [r.left + (x0 + x1) / 2 / k, r.top + (y0 + y1) / 2 / k]
    })
    const stroke = async (name, kind, y) => {
      await ink()
      const from = { x: 190, y }, to = { x: 270, y: y + 24 }, step = (i) => ({ x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 })
      if (kind === 'pen') {
        const pen = (type, q, buttons) => s.cdp.send('Input.dispatchMouseEvent', { type, ...q, button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: 1, pointerType: 'pen', force: 0.5 })
        await pen('mousePressed', step(0), 1)
        for (let i = 1; i <= 12; i++) { await pen('mouseMoved', step(i), 1); await s.frame() }
        await pen('mouseReleased', step(12), 0)
      } else {
        await s.touch('touchStart', [{ ...step(0), id: 1 }])
        for (let i = 1; i <= 12; i++) { await s.touch('touchMove', [{ ...step(i), id: 1 }]); await s.frame() }
        await s.touch('touchEnd', [])
      }
      await s.p.waitForTimeout(500)
      const at = await ink()
      out.push({ name, off: at ? Math.hypot(at[0] - (from.x + to.x) / 2, at[1] - (from.y + to.y) / 2) : Infinity })
    }
    /** 挪开一个祖先:尺寸不变,引擎的 ResizeObserver 不会来。 */
    const slide = async (x, y) => { await s.p.evaluate(({ x, y }) => { document.querySelector('.amx-boardhost').parentElement.style.transform = `translate(${x}px, ${y}px)` }, { x, y }); await s.p.waitForTimeout(200) }
    await stroke('原位,手指', 'touch', 300)
    await slide(48, 30); await stroke('挪开后,手指', 'touch', 360)
    await slide(0, 0); await stroke('挪回来,手指', 'touch', 420)
    const two = (d) => [{ x: 150 - d, y: 480, id: 1 }, { x: 240 + d, y: 480, id: 2 }]
    await s.touch('touchStart', [two(0)[0]]); await s.touch('touchStart', two(0)); await s.frame()
    for (let i = 1; i <= 12; i++) { await s.touch('touchMove', two(i * 4)); await s.frame() }
    await s.touch('touchEnd', []); await s.p.waitForTimeout(600)
    await stroke('缩放后,手指', 'touch', 560)
    await slide(-40, 24); await stroke('缩放后挪开,手指', 'touch', 620)
    await stroke('缩放后挪开,笔', 'pen', 320)
    await slide(30, -20); await stroke('再挪,笔', 'pen', 380)
    await s.close()
    return { ok: out.every((r) => r.off < 4), detail: out.map((r) => `${r.name} ${r.off === Infinity ? '画布上没有墨' : `${r.off.toFixed(1)}px`}`).join(' · ') }
  },
  async F11(b, o) {
    const s = await open(b, o)
    /** 离 (x, y) 最近的墨有多远,只找方圆 60px。 */
    const nearest = (x, y) => s.p.evaluate(({ x, y }) => {
      const c = document.querySelector('.excalidraw canvas.excalidraw__canvas.static'), r = c.getBoundingClientRect(), k = c.width / r.width
      const cx = (x - r.left) * k, cy = (y - r.top) * k, R = Math.round(60 * k), x0 = Math.round(cx - R), y0 = Math.round(cy - R)
      const px = c.getContext('2d').getImageData(x0, y0, 2 * R, 2 * R).data
      let best = Infinity
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 128 && px[i] < 110) best = Math.min(best, Math.hypot(x0 + (i / 4) % (2 * R) - cx, y0 + Math.floor(i / 4 / (2 * R)) - cy) / k)
      return best
    }, { x, y })
    const q = (i) => ({ x: 90 + i * 8, y: 420, id: 1 })
    await s.touch('touchStart', [q(0)])
    for (let i = 1; i <= 12; i++) { await s.touch('touchMove', [q(i)]); await s.frame() }
    await s.p.evaluate(() => { document.querySelector('.amx-boardhost').parentElement.style.transform = 'translate(0px, 45px)' }); await s.frame()
    for (let i = 13; i <= 26; i++) { await s.touch('touchMove', [q(i)]); await s.frame() }
    await s.touch('touchEnd', []); await s.p.waitForTimeout(500)
    const end = await nearest(q(26).x, q(26).y), n = (await s.saved()).length
    await s.close()
    return { ok: end < 4 && n === 1, detail: `抬手处离墨 ${end === Infinity ? '60px 以上' : `${end.toFixed(1)}px`},${n} 笔` }
  },
}

async function main() {
  if (process.env.XUAN_ASSETS && !fs.existsSync(path.join(process.env.XUAN_ASSETS, 'renderer.js'))) throw new Error('XUAN_ASSETS 里没有 renderer.js')
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  let bad = 0
  const line = (name, ok, detail) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  | ${detail}`) }
  const run = async (id, o) => { try { return await scenarios[id](browser, o) } catch (e) { return { ok: false, threw: true, detail: `抛错:${e.message.split('\n')[0]}` } } }
  try {
    // 三个一批:互不相干的页面,量的是次数和笔画,不是毫秒
    const jobs = [...Object.keys(scenarios).filter((id) => !process.env.ONLY || process.env.ONLY.split(',').includes(id)).map((id) => ({ id, o: {} })), ...(process.env.ONLY ? [] : ['F1', 'F2', 'F3']).map((id) => ({ id, o: { original: true }, control: true }))]
    for (let i = 0; i < jobs.length; i += 3) {
      const batch = jobs.slice(i, i + 3)
      const res = await Promise.all(batch.map((j) => run(j.id, j.o)))
      batch.forEach((j, k) => j.control ? line(`${j.id} 负对照:原版引擎必须红`, !res[k].ok && !res[k].threw, res[k].detail) : line(j.id, res[k].ok, res[k].detail))
    }
  } finally { await browser.close() }
  console.log(bad ? `\n${bad} 条未过` : '\n全部通过')
  process.exit(bad ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
