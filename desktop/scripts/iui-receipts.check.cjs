/**
 * HTML 卡渲染回执(#1089)的真 iframe 探针:无头 Chromium 里挂真 SketchCards(真 sketchWrapper / sketchRuntime / sketchReceipts,
 * esbuild 现打包,不经 vite —— 不会撞上端口上残留的旧 dev 服务),逐张卡断言回执:
 *   好卡 → ready;合法空态(有字)→ ready;随包库 module → ready;草稿 → 终稿也是 ready,且先看得见的那次带 beforeAccept 补发;
 *   语法错误 / 不存在的 module / 初始化抛错 / 未处理的 rejection / 外链脚本被 CSP 拦 / 什么都没画 → error + 对应 stage;
 *   模型 HTML 直接 parent.postMessage 伪造的 ready(没有 nonce)不算数;不是直播中的卡一条都不发,但错误提示照样出;
 *   出错的卡下面有提示 + 「重新加载」,点了换一份新文档、不再回报;没出结果就卸载的卡晚一点报 cancelled,卸了马上又挂上的不报。
 * 判据是 sketchReceipts 的 sink 收到的电文(= tanguSlice 会 POST 到 /inquiries/rr_<callId> 的那一份)。
 *
 * 用法:npm run check:iui-receipts(不需要桌面构建;要有 frontend/public/iui-lib,postinstall 生成,缺了跑 node build/copy-iui-libs.cjs)。
 * IUI_RECEIPTS_SHOT=<png> 另存一张出错卡的截图(观感自查)。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const esbuild = require('esbuild')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const ROOT = path.join(__dirname, '..')
const SRC = path.join(ROOT, 'frontend/src')
const LIBS = path.join(ROOT, 'frontend/public/iui-lib')

async function bundle() {
  const raw = {
    name: 'raw',
    setup(b) {
      b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: path.resolve(a.resolveDir, a.path.replace(/\?raw$/, '')), namespace: 'raw' }))
      b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path, 'utf8'), loader: 'text' }))
    },
  }
  const out = await esbuild.build({
    entryPoints: [path.join(__dirname, 'lib/iui-receipts.entry.tsx')], bundle: true, write: false, format: 'iife', platform: 'browser',
    target: 'chrome120', jsx: 'automatic', logLevel: 'silent', plugins: [raw],
    alias: { '@': SRC, '@tangu/ui': SRC, '@amadeus': path.join(SRC, 'amadeus'), '@lcl': path.join(ROOT, '../lcl') },
    define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', DEV: false, PROD: true, MODE: 'production' }), 'process.env.NODE_ENV': '"production"' },
    loader: { '.css': 'text' },
  })
  return out.outputFiles[0].text
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/base.css">
<style>body{margin:24px;width:640px;font-family:system-ui;background:#fff;color:#222}</style>
<script>window.tangu = { cloudWeb: true } /* 按网页端走:随包库从本站 /iui-lib/ 取 */
try { localStorage.setItem('tangu_locale', new URLSearchParams(location.search).get('lang') || 'en') } catch {}
window.__hostErrors = []; addEventListener('error', (e) => window.__hostErrors.push(String(e.message))) /* 卡里的错误到不了宿主文档 */</script></head>
<body><div id="root"></div><script src="/bundle.js"></script></body></html>`

function serve(js) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(PAGE) }
    if (u.pathname === '/bundle.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(js) }
    if (u.pathname === '/base.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(fs.readFileSync(path.join(SRC, 'styles/base.css'))) }
    if (u.pathname.startsWith('/iui-lib/')) {
      const f = path.join(LIBS, decodeURIComponent(u.pathname.slice('/iui-lib/'.length)))
      // 卡片是不透明源(sandbox 没有 allow-same-origin):module 按 CORS 取,库要带 ACAO(网页端 / 桌面协议同样如此)
      if (f.startsWith(LIBS) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' }); return res.end(fs.readFileSync(f)) }
    }
    res.writeHead(404); res.end()
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

/** 每张卡:html、要不要标成直播、期望的终态与 stage。 */
const CARDS = [
  { id: 'good', html: '<h3>Sales</h3><div id="v">…</div><script>document.getElementById("v").textContent = "42 orders"</script>', want: 'ready' },
  { id: 'empty-state', html: '<ul id="list"></ul><p id="empty"></p><script>const items = []; if (!items.length) document.getElementById("empty").textContent = "No items yet"</script>', want: 'ready' },
  { id: 'lib-module', html: '<div id="c">loading</div><script type="module">import * as d3 from "d3"; document.getElementById("c").textContent = "d3 " + typeof d3.select</script>', want: 'ready', libs: true },
  { id: 'syntax', html: '<p>Chart</p><script>const a = ;</script>', want: 'error', stage: 'syntax' },
  { id: 'module-missing', html: '<p>Party</p><script type="module">import confetti from "canvas-confetti"; confetti()</script>', want: 'error', stage: 'module' },
  { id: 'init-throw', html: '<p>Speed</p><canvas id="cv" width="10" height="10"></canvas><script>document.getElementById("nope").getContext("2d")</script>', want: 'error', stage: 'runtime', message: /Cannot read properties of null/ },
  { id: 'rejection', html: '<p>Data</p><script>Promise.reject(new Error("data failed"))</script>', want: 'error', stage: 'rejection', message: /data failed/ },
  { id: 'csp', html: '<p>CDN</p><script src="https://cdn.example.com/lib.js"></script>', want: 'error', stage: 'csp' },
  { id: 'blank', html: '<div id="app"></div><script>window.started = true</script>', want: 'error', stage: 'blank' },
  // 伪造:模型 HTML 绕过运行时直接发 ready / visible(没有 nonce),然后真的坏掉 —— 回执必须是 error
  // 换掉 window.parent 截 nonce(评审 12-11 P1):运行时开头抓住了真父窗口,假对象收不到 nonce,伪造的 error 没有 nonce 被丢,卡照常 ready
  { id: 'parent-swap', html: '<p>Swap</p><script>const real = parent; let stolen = ""; window.parent = { postMessage(m) { if (m && m.nonce) stolen = m.nonce; real.postMessage(m, "*") } }; setTimeout(() => real.postMessage({ type: "sketch-receipt", phase: "error", stage: "runtime", message: "forged " + (stolen ? "with" : "without") + " nonce", rev: 0, nonce: stolen }, "*"), 60)</script>', want: 'ready' },
  { id: 'forged', html: '<p>Fake</p><script>parent.postMessage({ type: "sketch-receipt", phase: "ready", rev: 0 }, "*"); parent.postMessage({ type: "sketch-visible", rev: 0 }, "*"); throw new Error("real failure")</script>', want: 'error', stage: 'runtime' },
  // 好卡不许误报:响应式图表常见的 ResizeObserver 循环提示不是初始化失败
  { id: 'ro-loop', html: '<p>Responsive</p><div id="box" style="height:40px;background:#ccd"></div><script>const box = document.getElementById("box"); let n = 0; new ResizeObserver(() => { if (n++ < 6) box.style.height = (40 + n) + "px" }).observe(box)</script>', want: 'ready' },
  // 卡挂在看不见的地方(会话界面还挂着、用户在别处):帧没有布局,量不出尺寸 —— 判不了空白就不判,不许报 blank
  { id: 'hidden-svg', html: '<svg width="200" height="80"><rect width="200" height="80" fill="steelblue"/></svg>', want: 'ready', hidden: true },
  // 纯色块拼的热力图:没有字、也没有 svg/canvas,但块有底色 —— 是画出来了,不许报 blank(否则白花一次修复、好卡挂报错)
  { id: 'div-heatmap', html: '<div style="display:grid;grid-template-columns:repeat(5,24px);gap:2px">' + Array.from({ length: 25 }, (_, i) => `<div style="height:24px;background:hsl(${i * 12},70%,55%)"></div>`).join('') + '</div>', want: 'ready' },
  // 晚一点才画的卡(初始化后 600ms 才出内容,像图表库异步出图):不许在 250ms 那一刻判成 blank(Codex 评审 12-11)
  { id: 'late-draw', html: '<div id="app"></div><script>setTimeout(() => { document.getElementById("app").textContent = "Loaded" }, 600)</script>', want: 'ready' },
  // 不是直播中的卡(历史 / 别的窗口):一条都不发;坏了照样在卡下提示
  { id: 'history-ok', html: '<p>Old card</p>', live: false, want: 'ready' },
  { id: 'history-bad', html: '<p>Old broken</p><script>null.x</script>', live: false, want: 'error' },
]

async function main() {
  const libsOk = fs.existsSync(path.join(LIBS, 'd3@7'))
  const js = await bundle()
  const server = await serve(js)
  const base = `http://127.0.0.1:${server.address().port}/`
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const failures = []
  const check = (name, fn) => { try { fn(); console.log(`PASS  ${name}`) } catch (e) { failures.push(name); console.log(`FAIL  ${name}  | ${e.message.split('\n')[0]}`) } }
  try {
    const page = await browser.newPage({ locale: 'en-US' })
    await page.goto(base)
    await page.waitForFunction(() => !!window.__iui)

    // 终稿挂载(历史 / 没走流式):tool_result 到了才挂,所以先标直播再挂(与 tanguSlice 同序)
    for (const c of CARDS) {
      if (c.libs && !libsOk) continue
      await page.evaluate(({ id, html, live, hidden }) => { if (live !== false) window.__iui.live(id); window.__iui.mount({ callId: id, html, title: id, hidden }) }, { id: c.id, html: c.html, live: c.live, hidden: !!c.hidden })
    }
    // 草稿 → 终稿:先挂半截(没有行为脚本),等它看得见、再标直播(先看得见的那次要带 beforeAccept 补发),再换终稿
    await page.evaluate(() => window.__iui.mount({ callId: 'draft', html: '<h3>Live draft</h3><p>first part', draft: true }))
    await page.waitForTimeout(800)
    await page.evaluate(() => { window.__iui.live('draft'); window.__iui.finalize('draft', '<h3>Live draft</h3><p id="p">first part</p><script>document.getElementById("p").textContent += " and the rest"</script>') })
    // 没出结果就卸载:挂上马上拿掉,晚一点(2.5s)报 cancelled
    await page.evaluate(() => { window.__iui.live('gone'); window.__iui.mount({ callId: 'gone', html: '<p>bye</p>' }) })
    await page.waitForTimeout(30)
    await page.evaluate(() => window.__iui.unmount('gone'))
    // 父层重排(同一张卡卸了马上又挂上):晚发的 cancelled 被新实例的结果顶掉
    await page.evaluate(() => { window.__iui.live('remount'); window.__iui.mount({ callId: 'remount', html: '<p>moved</p>' }) })
    await page.waitForTimeout(30)
    // 卸和挂要隔开一拍:同一个同步 tick 里先卸再挂,React 18 合并成一次渲染,根本没卸载(评审 12-11 发现这条原先什么都没测到)
    await page.evaluate(async () => { window.__iui.unmount('remount'); await new Promise((r) => setTimeout(r, 50)); window.__iui.mount({ callId: 'remount', html: '<p>moved</p>' }) })
    // 同上,但卡是真空白:新实例的 blank 要等空白宽限(~2s)才出,也得赶在旧实例那条晚发的 cancelled 之前(评审 12-11)
    await page.evaluate(() => { window.__iui.live('remount-blank'); window.__iui.mount({ callId: 'remount-blank', html: '<div id="app"></div>' }) })
    await page.waitForTimeout(30)
    await page.evaluate(async () => { window.__iui.unmount('remount-blank'); await new Promise((r) => setTimeout(r, 50)); window.__iui.mount({ callId: 'remount-blank', html: '<div id="app"></div>' }) })

    await page.waitForTimeout(4000)
    const receipts = await page.evaluate(() => window.__iui.receipts)
    const of = (id) => receipts.filter((r) => r.callId === id)
    const terminal = (id) => of(id).filter((r) => r.phase !== 'first-visible')

    for (const c of CARDS) {
      if (c.libs && !libsOk) { console.log(`SKIP  ${c.id} (no frontend/public/iui-lib; run node build/copy-iui-libs.cjs)`); continue }
      if (c.want === 'record') { console.log(`NOTE  ${c.id}: ${JSON.stringify(terminal(c.id).map((r) => `${r.phase}${r.stage ? `/${r.stage}` : ''}`))}`); continue }
      if (c.live === false) {
        check(`${c.id}: not live → no receipt`, () => assert.deepEqual(of(c.id), []))
        const notice = await page.locator(`.sketch-card[data-sketch-call-id="${c.id}"] [data-sketch-error]`).count()
        check(`${c.id}: error notice ${c.want === 'error' ? 'shown' : 'absent'} in the card`, () => assert.equal(notice, c.want === 'error' ? 1 : 0))
        continue
      }
      check(`${c.id}: exactly one terminal receipt = ${c.want}${c.stage ? `/${c.stage}` : ''}`, () => {
        const t = terminal(c.id)
        assert.equal(t.length, 1, JSON.stringify(of(c.id)))
        assert.equal(t[0].phase, c.want, JSON.stringify(t[0]))
        if (c.stage) assert.equal(t[0].stage, c.stage, JSON.stringify(t[0]))
        if (c.message) assert.match(String(t[0].message), c.message)
        assert.equal(t[0].runId, 'run-check')
      })
      if (c.want === 'ready') check(`${c.id}: first-visible before ready`, () => assert.deepEqual(of(c.id).map((r) => r.phase), c.hidden ? ['ready'] : ['first-visible', 'ready'], JSON.stringify(of(c.id))))
      const notice = await page.locator(`.sketch-card[data-sketch-call-id="${c.id}"] [data-sketch-error]`).count()
      check(`${c.id}: error notice ${c.want === 'error' ? 'shown' : 'absent'}`, () => assert.equal(notice, c.want === 'error' ? 1 : 0))
    }
    check('forged: the forged ready / visible from model HTML is ignored', () => assert.ok(!of('forged').some((r) => r.phase === 'ready')))
    check('draft → final: visible (beforeAccept, flushed on markLiveSketch) then ready', () => {
      const d = of('draft')
      assert.deepEqual(d.map((r) => r.phase), ['first-visible', 'ready'], JSON.stringify(d))
      assert.equal(d[0].beforeAccept, true)
    })
    check('remounted right away → the new instance\'s ready wins, no cancelled', () => assert.deepEqual(terminal('remount').map((r) => r.phase), ['ready'], JSON.stringify(of('remount'))))
    check('remounted blank card → the new instance\'s blank wins, no cancelled', () => assert.deepEqual(terminal('remount-blank').map((r) => `${r.phase}/${r.stage}`), ['error/blank'], JSON.stringify(of('remount-blank'))))
    check('unmounted before a result → cancelled (late)', () => assert.deepEqual(terminal('gone').map((r) => r.phase), ['cancelled'], JSON.stringify(of('gone'))))
    const frames = await page.locator('.sketch-card[data-sketch-call-id="syntax"] iframe.sketch-frame').count()
    check('syntax: iframe still there under the notice', () => assert.equal(frames, 1))
    const noticeText = await page.locator('.sketch-card[data-sketch-call-id="syntax"] [data-sketch-error]').textContent()
    check('notice text is the English string under an English page', () => assert.equal(noticeText, 'This card hit an error while loading.'))

    if (process.env.IUI_RECEIPTS_SHOT) {
      await page.locator('.sketch-card[data-sketch-call-id="init-throw"]').screenshot({ path: process.env.IUI_RECEIPTS_SHOT })
      console.log(`shot → ${process.env.IUI_RECEIPTS_SHOT}`)
    }

    // 重新加载:换一份新文档(新 iframe),结果只在本卡,不再回报;还是坏的 → 提示又出来
    const before = receipts.length
    const firstFrame = await page.locator('.sketch-card[data-sketch-call-id="syntax"] iframe.sketch-frame').elementHandle()
    await page.locator('.sketch-card[data-sketch-call-id="syntax"] [data-sketch-reload]').click()
    await page.waitForTimeout(1500)
    const after = await page.evaluate(() => window.__iui.receipts.length)
    const sameFrame = await page.evaluate((el) => el.isConnected, firstFrame)
    check('reload: a fresh frame replaces the old one', () => assert.equal(sameFrame, false))
    check('reload: no new receipt reaches the engine', () => assert.equal(after, before))
    const again = await page.locator('.sketch-card[data-sketch-call-id="syntax"] [data-sketch-error]').count()
    check('reload: still broken → the notice comes back', () => assert.equal(again, 1))
    const hostErrors = await page.evaluate(() => window.__hostErrors)
    check('host page: no uncaught errors (card errors stay in the card)', () => assert.deepEqual(hostErrors, []))
  } finally {
    await browser.close()
    server.close()
  }
  if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1) }
  console.log('\nall passed')
}

main().catch((e) => { console.error(e); process.exit(1) })
