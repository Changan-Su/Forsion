// 白板手写笔输入的真 Excalidraw 契约(harness ?board 模式,CDP 发真的笔 / 触摸事件)。
// 笔输入补丁 12-03 起随白板迁到 Forsion-Xuan:原理见该仓 src/penInput.ts,引擎补丁本体在 build/engine.cjs。
// 这里量的是随包 Xuan 的成品;负对照用的原版引擎来自本仓 devDependency @excalidraw/excalidraw,
// 其版本必须与 Xuan 的 fork 版本一致(否则负对照量的不是同一个引擎)。
//
//   P0 回归:从没见过笔时手指照常能画(补丁只管笔;这条原版补丁版都必须过,放最前 = 笔模式还没被打开)。
//   P1 丢点:一帧里连发好几下笔移动,笔画要把每个采样都收下(引擎原样每帧只留最后一个)。
//   P2 断笔:笔画到一半手掌按下、再抬起,这一笔不许被收掉 / 删掉,也不许被手掌带着缩放。
//   P3 手掌先放:手掌按着时笔落下,照样要画出来(引擎原样会把两者当双指,笔画不开始)。
//   P4 笔的抬起丢了:下一次(鼠标)按下要把上一笔收在笔最后到的地方,鼠标也要能接着画
//      (Codex 评审抓到:只认这支笔的过滤一度把引擎的补收笔也拦了,旧笔画的监听永远摘不掉)。
//   P5–P7 前一接触丢了抬起或在画布外取消：下一笔出墨，视口不动，旧笔画留在原地。
//   P8 双指缩放正常(选择工具)。P9 补收已采样的笔画时，末点保持在原处。
//   P10 手掌抬起后取消笔画。P11 橡皮擦取消后保留笔迹。P12 只结束被取消的平移。
//   P16–P18 双指张开:笔模式下拿着画笔 / 荧光笔、只用手指画时,都要放大,而且内容一直贴着手指。
//   P19 双指平移时间距来回差几像素,画布只移不缩。P20 缩放后抬起一根,剩下那根接着拖。P21 双指按着时笔落下照写。
//   纸张模式:P22 / P23 一根手指落在纸外照样缩放。P24 双指拖出界,松手回到界内。P26 纸外仍不能画。P25 别的手指在白板外面动,画布不跳。
//
// 每条都跑两遍:补丁版(public/excalidraw 的副本)必须过;**原版引擎**(拦下请求换成 node_modules 里没打补丁的)
// 必须红 —— 原版也绿 = 这条量不出补丁的作用,判台架失效(负对照,每次都跑)。
//
// 用法:npm run check:boardpen(自带起停 vite);或 npm run web 后 HARNESS_URL=… node scripts/board-pen.check.cjs
// ONLY=P16,P20 只跑这几条。
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort()
  for (const d of dirs.reverse()) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const BASE = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const ORIGINAL = path.join(__dirname, '../node_modules/@excalidraw/excalidraw/dist/obsidian/excalidraw.production.min.js')

/** 别用 0.5:引擎把压力恰好 0.5 的输入当鼠标、改走模拟压感,就量不到压感有没有跟着点走了 */
const PRESSURE = 0.7
const CANVAS = '.excalidraw canvas.excalidraw__canvas.interactive'
const SEED_PEN_ID = 90
const viewport = (p) => p.evaluate(() => window.__board.getViewport())
const sameViewport = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
const freedraws = (p) => p.evaluate(() => (window.__scene?.elements ?? []).filter((e) => e.type === 'freedraw' && !e.isDeleted))
const settle = (p) => p.waitForTimeout(450)

/** 一个跑场景的会话:页面 + CDP。patched=false 时把引擎换成原版。 */
async function open(browser, patched) {
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1000, height: 760 }, deviceScaleFactor: 1, hasTouch: true })
  const p = await ctx.newPage()
  const errs = []
  p.on('pageerror', (e) => errs.push(e.message))
  // P4 用:吞掉下一次笔的 pointerup(window 捕获阶段最先注册,引擎和 penInput 都收不到 = 抬起丢了)
  await p.addInitScript(() => {
    window.__touchIds = []
    window.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') window.__touchIds.push(e.pointerId) }, true)
    window.addEventListener('pointerup', (e) => {
      if (window.__dropPenUp && e.pointerType === 'pen') {
        window.__dropPenUp = false
        e.stopImmediatePropagation()
      }
    }, true)
  })
  // XUAN_ASSETS=<assets 目录>:量没发版的构建,或拿旧版对照
  const assets = process.env.XUAN_ASSETS && path.resolve(process.env.XUAN_ASSETS)
  if (assets) await p.route('**/excalidraw/*.js', (r) => {
    const name = path.basename(new URL(r.request().url()).pathname)
    let body = fs.readFileSync(path.join(assets, name), 'utf8')
    // 宿主只认版本号和自带清单一致的 renderer:另一个版本的构建不改这一处,白板不会出现,看起来像加载超时
    if (name === 'renderer.js') body = body.replace(/(ForsionXuanRenderer\s*=\s*\{\s*version:\s*)"[^"]+"/, `$1"${require('@forsion/xuan/manifest.json').version}"`)
    return r.fulfill({ body, contentType: 'application/javascript' })
  })
  if (!patched) await p.route('**/excalidraw/excalidraw.js', (r) => r.fulfill({ path: ORIGINAL, contentType: 'application/javascript' }))
  await p.goto(`${BASE}?board`, { timeout: 90_000 }) // 机器忙时 vite 首次打开要半分钟以上
  await p.waitForSelector(CANVAS, { timeout: 20000 })
  await p.waitForTimeout(600)
  const marker = await p.evaluate(() => globalThis.__forsionPenPatch ?? null)
  const box = await p.evaluate(() => {
    const r = document.querySelector('.excalidraw').getBoundingClientRect()
    return { x: r.x, y: r.y }
  })
  const cdp = await ctx.newCDPSession(p)
  const pen = (type, x, y, extra = {}) =>
    cdp.send('Input.dispatchMouseEvent', {
      type, x, y, pointerType: 'pen', button: type === 'mouseMoved' ? 'none' : 'left',
      buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, force: PRESSURE, ...extra,
    })
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts })
  const frame = () => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())))
  // 焦点给画布 + 选自由画笔(P = Draw)
  await p.mouse.click(box.x + 900, box.y + 700)
  await p.keyboard.press('p')
  await p.waitForTimeout(150)
  return { ctx, p, cdp, pen, touch, frame, box, errs, marker }
}

/** 一笔:笔落下 → 每帧 burst 次移动(不等帧,逼引擎在同一帧里收到好几下)→ 抬起。返回发出的移动数。 */
async function stroke(s, from, frames, burst, dx = 6, dy = 2, between = null) {
  await s.pen('mousePressed', from.x, from.y)
  await s.frame()
  let x = from.x
  let y = from.y
  let sent = 0
  for (let f = 0; f < frames; f++) {
    const batch = []
    for (let i = 0; i < burst; i++) {
      x += dx
      y += dy + (i % 2 ? 1.5 : -1.5) // 锯齿:每个采样都在不同位置,丢了就看得出
      batch.push(s.pen('mouseMoved', x, y))
      sent++
    }
    await Promise.all(batch)
    if (between) await between(f)
    await s.frame()
  }
  await s.pen('mouseReleased', x, y)
  await settle(s.p)
  return { sent, end: { x, y } }
}

/** 最后一个点的场景坐标(初始视口 scroll=0 / zoom=1 下 = 视口坐标 − 容器左上角) */
const lastScene = (el) => {
  const [px, py] = el.points[el.points.length - 1]
  return { x: el.x + px, y: el.y + py }
}
const near = (a, b, tol = 2.5) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol

async function scenarios(s) {
  const out = {}
  // P0 手指画一笔(此时还没见过笔,笔模式关着)
  {
    const before = (await freedraws(s.p)).length
    const f = { x: s.box.x + 120, y: s.box.y + 650, id: 3 }
    await s.touch('touchStart', [f])
    await s.frame()
    for (let i = 1; i <= 10; i++) {
      await s.touch('touchMove', [{ ...f, x: f.x + i * 10, y: f.y + i }])
      await s.frame()
    }
    await s.touch('touchEnd', [])
    await settle(s.p)
    const els = await freedraws(s.p)
    const el = els.length > before ? els[els.length - 1] : null
    const span = el ? { x: el.points[el.points.length - 1][0] - el.points[0][0], y: el.points[el.points.length - 1][1] - el.points[0][1] } : null
    out.P0 = {
      always: true,
      ok: !!el && el.points.length >= 10 && near(span, { x: 100, y: 10 }),
      detail: el ? `手指画出 ${el.points.length} 个点,位移 (${span.x.toFixed(1)},${span.y.toFixed(1)}) 应为 (100,10)` : '手指没画出笔画',
    }
  }
  // P1 丢点:30 帧 × 每帧 4 下
  {
    const before = (await freedraws(s.p)).length
    const { sent, end } = await stroke(s, { x: s.box.x + 120, y: s.box.y + 120 }, 30, 4, 4, 1)
    const els = await freedraws(s.p)
    const el = els[els.length - 1]
    const kept = el ? el.points.length - 1 : 0 // 第一个点是落笔处
    out.P1 = {
      ok: els.length === before + 1 && kept >= sent * 0.9 && near(lastScene(el), { x: end.x - s.box.x, y: end.y - s.box.y }) &&
        !el.simulatePressure && el.pressures.length === el.points.length && el.pressures.slice(1, -1).every((v) => Math.abs(v - PRESSURE) < 0.01), // 末点是引擎在抬笔时自己补的,压力 0
      detail: `发出 ${sent} 下移动,笔画收下 ${kept} 个点(${Math.round((kept / sent) * 100)}%)` +
        (el ? `;压感 ${el.simulatePressure ? '模拟' : el.pressures.length + '/' + el.points.length}` : ';没画出笔画'),
    }
  }
  // P2 断笔:画到第 5 帧手掌按下,第 12 帧手掌挪一下,第 18 帧手掌抬起,笔一直画到第 25 帧
  {
    const before = (await freedraws(s.p)).length
    const palm = { x: s.box.x + 700, y: s.box.y + 500, id: 7 }
    const { sent, end } = await stroke(s, { x: s.box.x + 120, y: s.box.y + 300 }, 25, 1, 8, 1, async (f) => {
      if (f === 5) await s.touch('touchStart', [palm])
      if (f === 12) await s.touch('touchMove', [{ ...palm, x: palm.x + 40, y: palm.y + 30 }])
      if (f === 18) await s.touch('touchEnd', [])
    })
    const els = await freedraws(s.p)
    const el = els[els.length - 1]
    const kept = el ? el.points.length - 1 : 0
    const last = el ? lastScene(el) : null
    out.P2 = {
      ok: els.length === before + 1 && kept >= sent * 0.9 && near(last, { x: end.x - s.box.x, y: end.y - s.box.y }),
      detail: `笔画数 ${before} → ${els.length};这一笔 ${kept}/${sent} 个点;末点场景坐标 ` +
        (last ? `(${last.x.toFixed(1)},${last.y.toFixed(1)}) 应在 (${(end.x - s.box.x).toFixed(1)},${(end.y - s.box.y).toFixed(1)})` : '无'),
    }
  }
  // P3 手掌先放:手掌按着、挪一下,笔落下画 15 帧,笔抬起后手掌才抬。
  //    手掌落笔前那一下挪动会单指平移画布(笔模式本来如此,分不出是手掌还是想平移的手指),
  //    所以这条不比绝对坐标,比笔画自身的位移:被当成双指缩放的话位移会跟着缩放走样。
  {
    const before = (await freedraws(s.p)).length
    const palm = { x: s.box.x + 700, y: s.box.y + 300, id: 9 }
    await s.touch('touchStart', [palm])
    await s.frame()
    await s.touch('touchMove', [{ ...palm, x: palm.x + 5, y: palm.y + 5 }])
    await s.frame()
    const start = { x: s.box.x + 120, y: s.box.y + 480 }
    const { sent, end } = await stroke(s, start, 15, 1, 8, 2)
    await s.touch('touchEnd', [])
    await settle(s.p)
    const els = await freedraws(s.p)
    const el = els.length > before ? els[els.length - 1] : null
    const kept = el ? el.points.length - 1 : 0
    const span = el ? { x: el.points[el.points.length - 1][0] - el.points[0][0], y: el.points[el.points.length - 1][1] - el.points[0][1] } : null
    const want = { x: end.x - start.x, y: end.y - start.y }
    out.P3 = {
      ok: !!el && kept >= sent * 0.9 && near(span, want),
      detail: el ? `画出了,${kept}/${sent} 个点,笔画位移 (${span.x.toFixed(1)},${span.y.toFixed(1)}) 应为 (${want.x},${want.y})` : '笔画没开始(手掌和笔被当成双指)',
    }
  }
  // P4 笔的抬起丢了 → 鼠标按下
  {
    const before = (await freedraws(s.p)).length
    await s.p.evaluate(() => { window.__dropPenUp = true })
    const start = { x: s.box.x + 500, y: s.box.y + 120 }
    const { end } = await stroke(s, start, 8, 1, 8, 2)
    const b = { x: s.box.x + 500, y: s.box.y + 600 }
    await s.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y, button: 'none', buttons: 0 })
    await s.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: b.x, y: b.y, button: 'left', buttons: 1, clickCount: 1 })
    for (let i = 1; i <= 10; i++) {
      await s.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x + i * 10, y: b.y, button: 'none', buttons: 1 })
      await s.frame()
    }
    await s.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x + 100, y: b.y, button: 'left', buttons: 0, clickCount: 1 })
    await settle(s.p)
    // 按创建顺序认:先笔后鼠标。P3 的手掌平移过画布,不比绝对坐标,比笔画自身的位移
    const [penEl, mouseEl] = (await freedraws(s.p)).slice(before)
    const span = penEl ? { x: penEl.points[penEl.points.length - 1][0] - penEl.points[0][0], y: penEl.points[penEl.points.length - 1][1] - penEl.points[0][1] } : null
    const want = { x: end.x - start.x, y: end.y - start.y }
    out.P4 = {
      ok: !!penEl && near(span, want) && !!mouseEl && mouseEl.points.length >= 8,
      detail: `笔那一笔位移 ${span ? `(${span.x.toFixed(1)},${span.y.toFixed(1)})` : '无'} 应为 (${want.x},${want.y})` +
        `;鼠标那一笔 ${mouseEl ? mouseEl.points.length + ' 个点' : '没画出来'}`,
    }
  }
  // A pen can start at the generic 0.5 pressure, then report genuine readings.
  const start = { x: s.box.x + 550, y: s.box.y + 450 }
  const samples = [[4, 0, 0.5], [8, 0, 0.8], [8, 4, 0.65], [8, 8, 0.35], [6, 6, 0.15]]
  await s.pen('mousePressed', start.x, start.y, { force: 0.5 })
  for (const [dx, dy, force] of samples) {
    await s.pen('mouseMoved', start.x + dx, start.y + dy, { force })
    await s.frame()
  }
  await s.pen('mouseReleased', start.x + 6, start.y + 6, { force: 0 })
  await settle(s.p)
  const hook = (await freedraws(s.p)).at(-1)
  const expected = [[0, 0, 0.5], ...samples]
  out.P13 = {
    ok: !hook.simulatePressure && hook.points.length === expected.length && expected.every(([x, y, force], i) =>
      near({ x: hook.points[i][0], y: hook.points[i][1] }, { x, y }, 0.01) && Math.abs(hook.pressures[i] - force) < 0.001),
    detail: JSON.stringify({ points: hook.points, pressures: hook.pressures }),
  }
  return out
}

/** CDP owns the current pen ID. Inject just the previous contact with a
 * different ID to model a driver that starts a new pointer sequence. */
async function seedPenContact(s, { wheel, canceled, sampled }) {
  await s.p.locator(CANVAS).evaluate(async (canvas, { x, y, wheel, canceled, sampled, pointerId }) => {
    const capture = canvas.setPointerCapture
    canvas.setPointerCapture = function (id) {
      if (id !== pointerId) capture.call(this, id)
    }
    const contact = {
      bubbles: true, cancelable: true, composed: true,
      pointerId, isPrimary: true, pointerType: 'pen',
      clientX: x, clientY: y, pressure: 0.7,
      button: wheel ? 1 : 0,
      buttons: wheel ? 4 : 1,
    }
    try {
      canvas.dispatchEvent(new PointerEvent('pointerdown', contact))
    } finally {
      canvas.setPointerCapture = capture
    }
    if (sampled) {
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        ...contact, button: -1, clientX: x + 28, clientY: y + 14,
      }))
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    if (canceled) {
      document.body.dispatchEvent(new PointerEvent('pointercancel', {
        ...contact, button: -1, buttons: 0,
      }))
    }
  }, { x: s.box.x + 660, y: s.box.y + 420, wheel, canceled, sampled, pointerId: SEED_PEN_ID })
  await s.frame()
}

async function recovery(s, { wheel = false, canceled = false, sampled = false }) {
  await seedPenContact(s, { wheel, canceled, sampled })
  const view = await viewport(s.p)
  if (canceled) {
    // Cancellation must stop the pan immediately, before another press
    // has a chance to run the engine's lost-release cleanup.
    await s.p.mouse.move(s.box.x + 760, s.box.y + 470)
    await s.frame()
  }
  const hoverStill = sameViewport(view, await viewport(s.p))
  const start = { x: s.box.x + 350, y: s.box.y + 260 }
  const { end } = await stroke(s, start, 10, 1, 8, 2)
  const els = await freedraws(s.p)
  const newStroke = els.at(-1)
  const newDrawn = els.length === (wheel ? 1 : 2) && newStroke.points.length >= 8 &&
    near({ x: newStroke.x, y: newStroke.y }, { x: 350, y: 260 }) &&
    near(lastScene(newStroke), { x: end.x - s.box.x, y: end.y - s.box.y })
  const old = wheel ? null : els[0]
  const oldEnd = old && lastScene(old)
  const oldRetained = wheel || (!!oldEnd && near(oldEnd, { x: 660 + (sampled ? 28 : 0), y: 420 + (sampled ? 14 : 0) }))
  const viewAfter = await viewport(s.p)
  return {
    ok: hoverStill && newDrawn && oldRetained && sameViewport(view, viewAfter),
    detail: JSON.stringify({ strokes: els.length, newDrawn, oldEnd, oldRetained, hoverStill, view, viewAfter }),
  }
}

async function pinch(s) {
  await s.p.locator('[data-tool="selection"]').click()
  const first = { x: s.box.x + 430, y: s.box.y + 280, id: 12 }
  const second = { x: s.box.x + 530, y: s.box.y + 380, id: 13 }
  const before = await viewport(s.p)
  await s.touch('touchStart', [first])
  await s.touch('touchStart', [first, second])
  await s.frame()
  await s.touch('touchMove', [first, { ...second, x: second.x + 90, y: second.y + 40 }])
  await s.frame()
  await s.touch('touchEnd', [])
  await settle(s.p)
  const after = await viewport(s.p)
  return { always: true, ok: after.z > before.z + 0.1, detail: `zoom ${before.z} → ${after.z}` }
}

/** 抬起一根手指,别的还按着。CDP 做不到(少报一个触点不会发 pointerup,touchEnd 是全部抬起),所以补发这一个事件。 */
const liftTouch = (s, nth) => s.p.evaluate(({ nth, canvas }) => {
  document.querySelector(canvas).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: window.__touchIds[nth], pointerType: 'touch', button: 0 }))
}, { nth, canvas: CANVAS })

/** 双指手势:先(可选)让笔写一笔打开笔模式、换工具,再落两根手指。`path` 逐帧给出两根手指的位置;
 *  返回每帧的视口,和「一开始在两指中点下的那一处内容」离当前中点多远(屏幕 px)。 */
async function twoFingers(s, { pen = true, tool = 'freedraw' }, frames) {
  if (pen) await stroke(s, { x: s.box.x + 120, y: s.box.y + 120 }, 8, 1)
  if (tool !== 'freedraw') await s.p.locator(`[data-tool="${tool}"]`).first().click()
  const at = ([a, b]) => [{ x: s.box.x + a[0], y: s.box.y + a[1], id: 21 }, { x: s.box.x + b[0], y: s.box.y + b[1], id: 22 }]
  const mid = ([a, b]) => ({ x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 })
  const strokes = (await freedraws(s.p)).length
  const start = await viewport(s.p)
  await s.touch('touchStart', [at(frames[0])[0]])
  await s.touch('touchStart', at(frames[0]))
  await s.frame()
  const c0 = mid(frames[0])
  const held = { x: c0.x / start.z - start.x, y: c0.y / start.z - start.y }
  const zooms = []
  let slip = 0
  for (const f of frames.slice(1)) {
    await s.touch('touchMove', at(f))
    await s.frame()
    const v = await viewport(s.p)
    const c = mid(f)
    zooms.push(v.z)
    slip = Math.max(slip, Math.hypot((held.x + v.x) * v.z - c.x, (held.y + v.y) * v.z - c.y))
  }
  return { start, zooms, slip, added: async () => (await freedraws(s.p)).length - strokes }
}
const spread = (n, step) => Array.from({ length: n + 1 }, (_, i) => [[420 - i * step, 380], [540 + i * step, 400]])

/** 张开双指:画布要放大,而且一直贴着手指;不留墨迹。 */
const pinchZoom = (opts) => async (s) => {
  const r = await twoFingers(s, opts, spread(16, 6))
  await s.touch('touchEnd', [])
  await settle(s.p)
  const end = (await viewport(s.p)).z
  const steady = r.zooms.every((z, i) => !i || z >= r.zooms[i - 1])
  const added = await r.added()
  return { ok: end > r.start.z * 1.8 && steady && r.slip < 1.5 && added === 0, detail: `zoom ${r.start.z} → ${end.toFixed(2)},内容离手指最多 ${r.slip.toFixed(1)}px,一路递增:${steady},多出笔画 ${added}` }
}

/** 双指平移:两指间距来回差几像素,画布只移不缩。 */
async function twoFingerPan(s) {
  const r = await twoFingers(s, { tool: 'selection' }, Array.from({ length: 21 }, (_, i) => [[420 + i * 5, 380 + i * 3], [540 + i * 5 + (i % 4) * 3, 400 + i * 3]]))
  await s.touch('touchEnd', [])
  const still = r.zooms.every((z) => z === r.start.z)
  return { ok: still && r.slip < 1.5, detail: `缩放不变:${still}(${Math.min(...r.zooms).toFixed(3)}–${Math.max(...r.zooms).toFixed(3)}),内容离手指最多 ${r.slip.toFixed(1)}px` }
}

/** 缩放完先抬起一根,剩下那根接着拖画布;全部抬起后再用一根手指拖,移动量不许翻倍。 */
async function panAfterPinch(s) {
  const frames = spread(10, 6)
  await twoFingers(s, {}, frames)
  await liftTouch(s, 0)
  await s.frame()
  const last = { x: s.box.x + frames.at(-1)[1][0], y: s.box.y + frames.at(-1)[1][1], id: 22 }
  const drag = async (from, point) => {
    const a = await viewport(s.p)
    for (let i = 1; i <= 10; i++) { await s.touch('touchMove', [{ ...point, x: from.x + i * 6, y: from.y + i * 4 }]); await s.frame() }
    const b = await viewport(s.p)
    return { x: (b.x - a.x) * b.z, y: (b.y - a.y) * b.z, zoomed: a.z !== b.z }
  }
  const rest = await drag(last, last)
  await s.touch('touchEnd', [])
  await settle(s.p)
  const fresh = { x: s.box.x + 400, y: s.box.y + 300, id: 23 }
  await s.touch('touchStart', [fresh])
  await s.frame()
  const again = await drag(fresh, fresh)
  await s.touch('touchEnd', [])
  const moved = (m) => !m.zoomed && near(m, { x: 60, y: 40 }, 1.5)
  return { ok: moved(rest) && moved(again), detail: `剩下一根拖 (60,40) → 画布 (${rest.x.toFixed(0)},${rest.y.toFixed(0)});重新落一根 → (${again.x.toFixed(0)},${again.y.toFixed(0)})` }
}

/** 纸张模式:三张 A4,缩到整页都看得见,左右各露出一截纸外。返回纸左边缘在屏幕上的 x。 */
async function paper(s, { pen = true, tool = 'freedraw' } = {}) {
  await s.p.evaluate(() => window.__board.setSettings({ paper: 'A4', pageLast: 2 }))
  await settle(s.p)
  if (pen) await stroke(s, { x: s.box.x + 300, y: s.box.y + 200 }, 4, 1)
  await s.p.mouse.move(s.box.x + 500, s.box.y + 300)
  for (let i = 0; i < 6; i++) await s.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: s.box.x + 500, y: s.box.y + 300, deltaX: 0, deltaY: 100, modifiers: 2 })
  await settle(s.p)
  if (tool !== 'freedraw') await s.p.locator(`[data-tool="${tool}"]`).first().click()
  const v = await viewport(s.p)
  return { left: v.x * v.z, view: v }
}

/** 一根手指落在纸外、一根落在纸上:照样缩放,贴着手指,不留墨迹。 */
const pinchFromMargin = (opts) => async (s) => {
  const { left } = await paper(s, opts)
  const x = Math.round(left / 2)
  const r = await twoFingers(s, { pen: false }, Array.from({ length: 15 }, (_, i) => [[x + i * 2, 380], [left + 160 + i * 9, 400]]))
  await s.touch('touchEnd', [])
  const added = await r.added()
  const end = r.zooms.at(-1)
  return { ok: left > 40 && end > r.start.z * 1.2 && r.slip < 1.5 && added === 0, detail: `纸左边在 ${left.toFixed(0)}px,手指落在 ${x}px;zoom ${r.start.z.toFixed(2)} → ${end.toFixed(2)},内容离手指最多 ${r.slip.toFixed(1)}px,多出笔画 ${added}` }
}

/** 双指把纸拖出边界,松手后要回到界内(引擎以为手还按着,宿主就一直不收)。 */
async function clampAfterTwoFingers(s) {
  const { left, view } = await paper(s, { tool: 'selection' })
  const r = await twoFingers(s, { pen: false }, Array.from({ length: 15 }, (_, i) => [[left + 60 + i * 20, 300 + i * 20], [left + 180 + i * 20, 300 + i * 20]]))
  const out = await viewport(s.p)
  await s.touch('touchEnd', [])
  await settle(s.p)
  const back = await viewport(s.p)
  const moved = Math.hypot(out.x - r.start.x, out.y - r.start.y) * out.z
  // 纸顶最低停在顶部工具栏下面 8px,再让出「新建页面」那 44px(Xuan 0.2.6 起;更早的版本停得更高)
  const bar = await s.p.evaluate(() => {
    const host = document.querySelector('.excalidraw').getBoundingClientRect()
    const tops = [...document.querySelectorAll('.excalidraw .App-menu_top > *')].map((el) => el.getBoundingClientRect()).filter((b) => b.height && b.top < host.top + host.height / 2)
    return Math.max(0, ...tops.map((b) => b.bottom - host.top))
  })
  const [from, top] = [out.y * out.z, back.y * back.z]
  return { ok: moved > 200 && near({ x: back.x * back.z, y: 0 }, { x: left, y: 0 }) && top <= bar + 8 + 44 + 1.5, detail: `拖出 ${moved.toFixed(0)}px;纸左边 ${left.toFixed(0)} → ${(out.x * out.z).toFixed(0)} → 松手 ${(back.x * back.z).toFixed(0)};纸顶 ${from.toFixed(0)} → 松手 ${top.toFixed(0)},工具栏底边 ${bar.toFixed(0)}(缩放 ${view.z.toFixed(2)})` }
}

/** 单指平移时,别的手指在白板之外的界面上动:画布只跟着原来那根。 */
async function strayFinger(s) {
  await stroke(s, { x: s.box.x + 120, y: s.box.y + 120 }, 8, 1)
  await s.p.evaluate(() => {
    const el = document.body.appendChild(document.createElement('div'))
    el.style.cssText = 'position:fixed;right:0;bottom:0;width:120px;height:120px;z-index:99999;touch-action:none'
  })
  const a = (i) => ({ x: s.box.x + 300 + i * 5, y: s.box.y + 400, id: 31 })
  const b = (i) => ({ x: 920 + i, y: 700, id: 30 })
  const start = await viewport(s.p)
  // 引擎一帧只认最后报上来的那次移动。CDP 按触点 id 从大到小报,所以外面那根的 id 要小
  await s.touch('touchStart', [b(0)])
  await s.touch('touchStart', [b(0), a(0)])
  await s.frame()
  let off = 0
  for (let i = 1; i <= 12; i++) {
    await s.touch('touchMove', [b(i), a(i)])
    await s.frame()
    const v = await viewport(s.p)
    off = Math.max(off, Math.hypot(v.x - start.x - i * 5, v.y - start.y))
  }
  await s.touch('touchEnd', [])
  return { ok: off < 1.5, detail: `画布离手指最多 ${off.toFixed(0)}px` }
}

/** 纸外还是不能画:笔、鼠标、(没开笔模式时的)手指在纸外划,都不出笔画。 */
async function noInkOffPaper(s) {
  const { left } = await paper(s, { pen: false })
  const from = { x: s.box.x + left / 2, y: s.box.y + 300, id: 41 }
  await s.touch('touchStart', [from])
  for (let i = 1; i <= 12; i++) { await s.touch('touchMove', [{ ...from, x: from.x + i * 12 }]); await s.frame() }
  await s.touch('touchEnd', [])
  await settle(s.p)
  const finger = (await freedraws(s.p)).length
  const two = (i) => [{ ...from, x: from.x + i * 9 }, { ...from, y: from.y + 90, x: from.x + i * 12, id: 42 }]
  await s.touch('touchStart', [two(0)[0]])
  await s.touch('touchStart', two(0))
  for (let i = 1; i <= 12; i++) { await s.touch('touchMove', two(i)); await s.frame() }
  await s.touch('touchEnd', [])
  await settle(s.p)
  const pair = (await freedraws(s.p)).length
  await stroke(s, from, 12, 1, 12, 0)
  const all = (await freedraws(s.p)).length
  return { always: true, ok: left > 40 && all === 0, detail: `一根手指 ${finger} 笔,再来两根 ${pair} 笔,再加上笔 ${all} 笔` }
}

/** 双指还按着时笔落下:笔画照写,手指再动画布不动。 */
async function penDuringPinch(s) {
  const frames = spread(8, 6)
  const r = await twoFingers(s, {}, frames)
  const before = await viewport(s.p)
  let shift = false
  const at = (f) => { const [a, b] = frames.at(-1); return [{ x: s.box.x + a[0] - f * 3, y: s.box.y + a[1], id: 21 }, { x: s.box.x + b[0] + f * 3, y: s.box.y + b[1], id: 22 }] }
  await stroke(s, { x: s.box.x + 200, y: s.box.y + 560 }, 12, 2, 6, 2, async (f) => {
    await s.touch('touchMove', at(f))
    shift ||= !sameViewport(before, await viewport(s.p))
  })
  await s.touch('touchEnd', [])
  await settle(s.p)
  const added = await r.added()
  return { ok: added === 1 && !shift, detail: `写出 ${added} 笔,画布动了:${shift}` }
}

const cancelPointer = (s, pointerId, pointerType = 'pen') => s.p.evaluate(({ pointerId, pointerType }) => {
  document.body.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId, pointerType, button: -1 }))
}, { pointerId, pointerType })

async function palmThenCancel(s) {
  await seedPenContact(s, { sampled: true })
  const palm = { x: s.box.x + 710, y: s.box.y + 500, id: 15 }
  await s.touch('touchStart', [palm])
  await s.touch('touchEnd', [])
  await cancelPointer(s, SEED_PEN_ID)
  await s.frame()
  const beforeHover = await freedraws(s.p)
  // The canceled ID must no longer add samples even if a hover arrives.
  await s.p.locator(CANVAS).evaluate((canvas, { pointerId, x, y }) => {
    canvas.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, pointerId, pointerType: 'pen', clientX: x, clientY: y, button: -1,
    }))
  }, { pointerId: SEED_PEN_ID, x: s.box.x + 750, y: s.box.y + 480 })
  await settle(s.p)
  const [el] = await freedraws(s.p)
  const end = el && lastScene(el)
  return {
    ok: beforeHover.length === 1 && !!end && near(end, { x: 688, y: 434 }),
    detail: JSON.stringify({ end, countBeforeHover: beforeHover.length }),
  }
}

async function cancelEraser(s) {
  const from = { x: s.box.x + 350, y: s.box.y + 310 }
  await stroke(s, from, 12, 1, 8, 0)
  await s.p.locator('[data-tool="eraser"]').click()
  const eraseAcrossStroke = async () => {
    await s.p.mouse.move(from.x + 42, from.y - 25)
    await s.p.mouse.down()
    await s.p.mouse.move(from.x + 42, from.y + 25, { steps: 7 })
    await s.frame()
  }
  await s.p.evaluate(() => {
    window.addEventListener('pointerdown', (e) => { window.__eraserPointerId = e.pointerId }, { once: true, capture: true })
  })
  await eraseAcrossStroke()
  const id = await s.p.evaluate(() => window.__eraserPointerId)
  await cancelPointer(s, id, 'mouse')
  // Deliver a mouseup too, to catch leaked drag listeners committing later.
  await s.p.mouse.up()
  await settle(s.p)
  const afterCancel = (await freedraws(s.p)).length
  await eraseAcrossStroke()
  await s.p.mouse.up()
  await settle(s.p)
  const afterRelease = (await freedraws(s.p)).length
  return { ok: afterCancel === 1 && afterRelease === 0, detail: JSON.stringify({ afterCancel, afterRelease }) }
}

async function panCancelOwnership(s) {
  await seedPenContact(s, { sampled: true })
  await s.p.evaluate(() => {
    const second = document.createElement('div')
    second.className = 'pen-check-second'
    second.style.cssText = 'position:fixed;right:0;top:0;width:400px;height:280px;z-index:1000'
    document.body.appendChild(second)
    window.ReactDOM.createRoot(second).render(window.React.createElement(window.ExcalidrawLib.Excalidraw, {
      viewModeEnabled: true,
      onExcalidrawAPI: (api) => { window.__penCheckSecond = api },
    }))
  })
  const secondCanvas = s.p.locator(`.pen-check-second ${CANVAS}`)
  await secondCanvas.waitFor()
  const panId = SEED_PEN_ID + 1
  const started = await secondCanvas.evaluate((canvas, pointerId) => {
    // Enter the pinned fork's pan session directly so the two boards can have
    // overlapping pointer lifetimes despite its shared pointerdown cleanup.
    const key = Object.keys(canvas).find((name) => name.startsWith('__reactFiber'))
    let fiber = canvas[key]
    while (fiber && !fiber.stateNode?.handleCanvasPanUsingWheelOrSpaceDrag) fiber = fiber.return
    return fiber.stateNode.handleCanvasPanUsingWheelOrSpaceDrag(new PointerEvent('pointerdown', {
      pointerId, pointerType: 'pen', button: 1, buttons: 4, clientX: 700, clientY: 150,
    }))
  }, panId)
  const secondView = () => s.p.evaluate(() => {
    const { scrollX, scrollY, zoom } = window.__penCheckSecond.getAppState()
    return { x: scrollX, y: scrollY, z: zoom.value }
  })
  // 平移只跟着发起它的那个指针
  const move = (x, y) => s.p.evaluate(({ pointerId, x, y }) => {
    document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId, pointerType: 'pen', buttons: 4, clientX: x, clientY: y }))
  }, { pointerId: panId, x, y })
  // 平移按帧下发,机器忙时一帧不够:读早了,原版引擎没停下的平移看起来也像停了
  const before = await secondView()
  await cancelPointer(s, SEED_PEN_ID)
  await move(770, 190)
  await settle(s.p)
  const during = await secondView()
  await cancelPointer(s, panId)
  await s.frame()
  await move(820, 220)
  await settle(s.p)
  const after = await secondView()
  return {
    ok: started && during.x > before.x + 30 && sameViewport(during, after),
    detail: JSON.stringify({ started, before, during, after }),
  }
}

async function writeThroughRemoteUpdate(s) {
  const x = s.box.x + 420, y = s.box.y + 400
  await s.pen('mousePressed', x, y)
  await s.pen('mouseMoved', x + 6, y + 2)
  await s.frame()
  await s.p.evaluate(() => {
    const active = window.__scene.elements.at(-1)
    window.__board.applyRemote({ elements: [{ ...active, id: 'remote-ink', index: 'a1', y: active.y + 50 }] })
  })
  await s.frame()
  await s.pen('mouseMoved', x + 16, y + 8)
  await s.frame()
  await s.pen('mouseReleased', x + 16, y + 8)
  await settle(s.p)
  const strokes = await freedraws(s.p)
  const local = strokes.find(el => el.id !== 'remote-ink')
  const last = local?.points.at(-1)
  return { always: true, ok: strokes.length === 2 && last?.[0] === 16 && last?.[1] === 8, detail: JSON.stringify({ last, count: strokes.length }) }
}

async function shortFlickPressure(s) {
  // 再点一下已经选中的画笔 = 开笔尖菜单(Xuan 0.2.3 起);「手写」可能收在「更多」里
  await s.p.locator('.amx-toolbar [data-tool="freedraw"]').click()
  const nib = s.p.locator('.ink-choice', { hasText: /^(手写|Handwriting)/ })
  if (!(await nib.count())) await s.p.locator('.ink-choice[aria-expanded="false"]').click({ timeout: 5000 })
  await nib.click({ timeout: 5000 })
  await s.p.keyboard.press('Escape')
  const x = s.box.x + 480, y = s.box.y + 410
  for (const force of [0.15, 0.85]) {
    await s.pen('mousePressed', x, y, { force: 0.5 })
    await s.frame()
    await s.pen('mouseMoved', x + 20, y, { force })
    await s.frame()
    await s.pen('mouseReleased', x + 20, y, { force: 0 })
    await settle(s.p)
  }
  const detail = await s.p.evaluate(async () => {
    const strokes = window.__scene.elements.slice(-2)
    const outlines = await Promise.all(strokes.map(async el => {
      const svg = await window.ExcalidrawLib.exportToSvg({ elements: [el], appState: { exportBackground: false }, files: {} })
      return [...svg.querySelectorAll('g path[d]')].map(p => p.getAttribute('d')).join(' ')
    }))
    return { pressures: strokes.map(el => el.pressures), visibleDifference: !!outlines[0] && !!outlines[1] && outlines[0] !== outlines[1] }
  })
  return { ok: detail.visibleDifference && detail.pressures.every((ps, i) =>
    ps.length === 3 && Math.abs(ps[1] - [0.15, 0.85][i]) < 0.001 && ps[2] === ps[1]), detail: JSON.stringify(detail) }
}

/** Exercise the editable embed and real drawing store. Count whole-board exports
 * during movement, then close while the pen is still down and reopen the file. */
async function writingSave(browser) {
  const p = await browser.newPage({ viewport: { width: 1000, height: 760 }, hasTouch: true })
  try {
    await p.addInitScript(() => {
      const stringify = JSON.stringify
      window.boardExports = 0
      JSON.stringify = function (value, ...args) {
        if (value?.type === 'excalidraw' && Array.isArray(value.elements)) window.boardExports++
        return stringify.call(this, value, ...args)
      }
    })
    await p.goto(BASE + '?board-writing')
    await p.waitForSelector(CANVAS)
    const cdp = await p.context().newCDPSession(p)
    const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', {
      type, x, y, pointerType: 'pen', force: 0.75, button: type === 'mouseMoved' ? 'none' : 'left',
      buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1,
    })
    await p.mouse.click(800, 550)
    await p.keyboard.press('p')
    await p.waitForSelector('[data-tool="freedraw"][aria-pressed="true"]')
    await pen('mousePressed', 400, 350)
    await p.waitForTimeout(50)
    await p.evaluate(() => { window.boardExports = 0 })
    for (let i = 1; i <= 16; i++) {
      await pen('mouseMoved', 400 + i, 350 + i)
      await p.evaluate(() => new Promise(requestAnimationFrame))
    }
    const during = await p.evaluate(() => window.boardExports)
    await p.evaluate(() => window.closeBoard())
    await p.waitForSelector(CANVAS, { state: 'detached' })
    await pen('mouseReleased', 416, 366)
    await p.waitForFunction(() => /"type":\s*"freedraw",\s*"x"|"points"/.test(sessionStorage.getItem('Tablet.excalidraw.md') ?? ''))
    const exports = await p.evaluate(() => window.boardExports)
    await p.reload()
    await p.waitForSelector(CANVAS)
    // 重开会恢复画笔工具:这时在画布上点一下拿焦点,本身就画了一个点
    await p.waitForSelector('[data-tool="freedraw"][aria-pressed="true"]')
    await pen('mousePressed', 480, 400)
    await pen('mouseReleased', 480, 400)
    // 按解析后的笔画数等:文件头的工具设置里也有 "freedraw" 这个词
    await p.waitForFunction(() => {
      const json = sessionStorage.getItem('Tablet.excalidraw.md')?.match(/`{3}json\s*([\s\S]*?)`{3}/)?.[1]
      return json && JSON.parse(json).elements.filter(e => e.type === 'freedraw' && !e.isDeleted).length >= 2
    }, null, { timeout: 5000 }).catch(() => {})
    const strokes = await p.evaluate(() => {
      const source = sessionStorage.getItem('Tablet.excalidraw.md')
      const scene = JSON.parse(source.match(/`{3}json\s*([\s\S]*?)`{3}/)[1])
      return scene.elements.filter(e => e.type === 'freedraw' && !e.isDeleted)
    })
    const last = strokes[0]?.points.at(-1)
    return { ok: during === 0 && exports > 0 && strokes.length === 2 && near({ x: last?.[0], y: last?.[1] }, { x: 16, y: 16 }, 0.01)
      && strokes[1].points.length >= 2, detail: JSON.stringify({ during, exports, strokes: strokes.length, last }) }
  } finally {
    await p.close()
  }
}

;(async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  let failed = 0
  const runs = {}
  const only = process.env.ONLY?.split(',')
  const wants = (...names) => !only || names.some((n) => only.includes(n))
  for (const patched of [true, false]) {
    const s = await open(browser, patched)
    const tag = patched ? '补丁版' : '原版引擎(负对照)'
    if (patched && !(s.marker >= 7)) {
      console.log(`FAIL  ${tag}:副本没打补丁(__forsionPenPatch=${s.marker}),先跑 node build/copy-excalidraw-assets.cjs`)
      failed++
    }
    runs[tag] = wants('P0', 'P1', 'P2', 'P3', 'P4', 'P13') ? await scenarios(s) : {}
    await s.ctx.close()
    const cases = {
      P5: (board) => recovery(board, {}),
      P6: (board) => recovery(board, { wheel: true }),
      P7: (board) => recovery(board, { wheel: true, canceled: true }),
      P8: pinch,
      P9: (board) => recovery(board, { sampled: true }),
      P10: palmThenCancel,
      P11: cancelEraser,
      P12: panCancelOwnership,
      P14: writeThroughRemoteUpdate,
      P15: shortFlickPressure,
      P16: pinchZoom({}),
      P17: pinchZoom({ tool: 'highlighter' }),
      P18: pinchZoom({ pen: false }),
      P19: twoFingerPan,
      P20: panAfterPinch,
      P21: penDuringPinch,
      P22: pinchFromMargin({}),
      P23: pinchFromMargin({ pen: false }),
      P24: clampAfterTwoFingers,
      P25: strayFinger,
      P26: noInkOffPaper,
    }
    for (const [name, run] of Object.entries(cases)) {
      if (!wants(name)) continue
      const board = await open(browser, patched)
      try {
        runs[tag][name] = await run(board)
        s.errs.push(...board.errs)
      } finally {
        await board.ctx.close()
      }
    }
    for (const [k, r] of Object.entries(runs[tag])) {
      const pass = patched || r.always ? r.ok : !r.ok
      if (!pass) failed++
      console.log(`${pass ? 'PASS' : 'FAIL'}  [${tag}] ${k} ${patched || r.always ? '' : '应当红:'}${r.ok ? '过' : '没过'}  | ${r.detail}`)
    }
    if (s.errs.length) {
      failed++
      console.log(`FAIL  [${tag}] 页面报错:${s.errs.join(' / ')}`)
    }
  }
  const save = wants('save') && await writingSave(browser)
  if (save && !save.ok) failed++
  if (save) console.log(`${save.ok ? 'PASS' : 'FAIL'}  [白板存储] 运笔、按笔关页和重开 ${save.detail}`)
  await browser.close()
  console.log(failed ? `\n${failed} 条没过` : '\n全部通过')
  process.exit(failed ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
