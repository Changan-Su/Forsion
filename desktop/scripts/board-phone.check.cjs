// 白板外壳「手机 B」的宿主那半:手机单列壳里,画布的汉堡菜单交给页面「⋯」(BoardShell.menuItems,shellMode 'page')。
// 载具 = 手机 App 的页面那半在桌面 Chromium 里(mobile 的 vite dev,同 mobile/scripts/phone-stage.cjs / calendar-phone.check.cjs):
// 手机 App 自己的包在普通浏览器里不装 installBrowserChrome(mobileEntry:`tangu.mobile` 在 = 开发 / 台架替身,那层只给 Tangu Web /
// Unit 设备页),所以照 phone-stage 从页面里装原生顶栏的替身:引擎的 installNativeChromeHost({ spaces:true }) + applyChromeLayout。
// 壳于是当它是 Android 原生宿主:两级导航、手机形态、页面「⋯」读 `more`。胶囊本身是原生的、这里不画 —— 「⋯」= 状态里 more 没被关
// (原生胶囊照它画钮),点它 = dispatchNativeChromeAction('more');浏览器里没有原生半屏,壳回落到网页版半屏(.mb-sheet,行上
// data-page-action),行与 Android 原生半屏同一份(moreModel().page)。
// desktop 的 harness.html?board-shell 没有单列壳,拍不到页面「⋯」,所以这台不走 e2e-editor.cjs。
// 手机形态要两边都认:壳(浏览器顶栏 + 竖屏 390×844 = usePhoneForm)和 Xuan 引擎(formFactor 'phone':UA 是 Android、
// 屏幕短边 < 600,见 Xuan src/prepare.ts getObsidianDevice)。所以上下文给 Android UA + screen,开跑先断言这几样(P0)。
//
//   S0 新版画布:`.amx-boardhost[data-phone][data-shell="page"]`(只有带手机外壳的 Xuan 才有)。旧 Xuan 这条红 = 整支的负对照;
//      后面各条(S5 除外)在没有新版画布时一并记红、不白等超时。S0 之前另有一条不计分的台架自检:「⋯」开得出半屏、点遮罩收得起。
//   S1 画布自己的汉堡钮(.main-menu-trigger)藏掉了。
//   S2 顶栏有「⋯」(状态 more 没被关),点开半屏列出画布菜单那批行:export / copy-png / find / library / grid / snap / view / canvas
//      (网页版半屏的行 data-page-action="<id>";Tangu Web 的浏览器半屏 data-sheet-item="page:<id>" 也认)。
//   S3 点「网格」:画布的网格开关翻转 —— 再开「⋯」那一行的勾跟着变(勾 = 画布自己的网格模型,宿主 getter 每次开菜单现取);
//      存储里的网格(无限画布在场景 appState.gridModeEnabled,纸张在设置 gridH / gridV)只打在旁证里。
//   S4 底部工具岛 `.amx-toolbar[data-phone]`:7 颗 [data-tool] + 1 颗 [data-more]。
//   S5(在 S0 之前跑,不看 Xuan 版本)右栏抽屉在手机上开得出来(状态 right = 顶栏有右栏钮;另有右缘左滑),但白板不带「素材库」标签(features/amadeus.tsx:单列壳不给 board-library)。
//   S6 选中一个形状 → 出 `[data-testid="board-phone-drawer"]`。
//   S7 右栏抽屉开着时「⋯」→「画布与纸张」:右栏先收起,出 `[data-testid="board-phone-canvas"]` 底部抽屉(不压在抽屉底下)。
//   S7b 抽屉里点画布背景(引擎取色器的触发钮):完整色板浮层出来,且压在抽屉之上(色块中心 elementFromPoint 落在它自己身上)。
//   S8 「⋯」→「素材库」:出引擎自己的素材库侧栏(.layer-ui__library / .library-menu)。
//   S9(S5 之前跑)画笔工具下贴着屏幕左右边起笔:是在写字,整页不动、不拖出抽屉;换成抓手工具,左缘照旧拖得出来。
//      要带 `data-draws` 的 Xuan(0.2.4 之后),旧版这条红。
//
// 用法(desktop 目录):npm run check:boardphone(自起 mobile 的 vite,空闲端口;跑完自己关)
//   XUAN_ASSETS=<目录>:用该目录里的 Xuan 构建(布局同 node_modules/@forsion/xuan/assets:renderer.js、excalidraw.js…)。
//     缺省:desktop/frontend/public/excalidraw 有构建就用它,否则 node_modules 里钉的那份(= 已发版的旧 Xuan,S0 起整片红)。
//     未发版 Xuan:在 Xuan 仓构建后把 assets/ 指过来即可;renderer.js 里的版本戳和 node_modules 的 manifest 对不上时,台架在供给时
//     改成 manifest 的版本(否则宿主报 renderer version mismatch,测不到画布),并在开头打一行说明。
//   负对照:node build/copy-excalidraw-assets.cjs --out <临时目录>,再 XUAN_ASSETS=<临时目录> —— S0 起应整片红。
//   BOARD_PHONE_EXPECT=old:旧 Xuan 的兼容那一面(和负对照用同一份旧构建,这回该全绿):C1 画布自己的汉堡钮还在、C2 页面「⋯」
//     里没有画布那批行 —— 「藏了汉堡 ⇔ 宿主有行」那条不变量的另一半,旧画布两头都丢了也能被抓到。
//   BOARD_PHONE_PORT=<端口> 指定端口;BOARD_PHONE_OUT=<目录> 截图落点(缺省系统临时目录下的 forsion-board-phone)。
//   BOARD_PHONE_THEME=dark 深色(写 forsion_theme_pref=dark + prefers-color-scheme);BOARD_PHONE_SHOTS=<目录> 另存四张交付图
//   pr3-page-{1-board,2-more,3-canvas,4-library}-<light|dark>.png。
// ⚠️ 不进 PR 快检查:Genesis 钉的是已发版 Xuan,那份没有手机外壳,这台在 CI 上恒红(同 check:boardshell / check:boardlive)。
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const net = require('node:net')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright-core')
const { findChromium } = require('./lib/find-chromium.cjs')

const DESKTOP = path.resolve(__dirname, '..')
const MOBILE = path.resolve(DESKTOP, '../mobile')
const XUAN_PKG = path.dirname(require.resolve('@forsion/xuan/manifest.json', { paths: [DESKTOP] }))
const MANIFEST_VERSION = JSON.parse(fs.readFileSync(path.join(XUAN_PKG, 'manifest.json'), 'utf8')).version
const LOCAL_ASSETS = path.join(DESKTOP, 'frontend/public/excalidraw')
const ASSETS = process.env.XUAN_ASSETS ? path.resolve(process.env.XUAN_ASSETS)
  : fs.existsSync(path.join(LOCAL_ASSETS, 'renderer.js')) ? LOCAL_ASSETS : path.join(XUAN_PKG, 'assets')
const OUT = path.resolve(process.env.BOARD_PHONE_OUT || path.join(os.tmpdir(), 'forsion-board-phone'))
const THEME = process.env.BOARD_PHONE_THEME === 'dark' ? 'dark' : 'light'
const SHOTS = process.env.BOARD_PHONE_SHOTS ? path.resolve(process.env.BOARD_PHONE_SHOTS) : null
const EXPECT_OLD = process.env.BOARD_PHONE_EXPECT === 'old'
const SCREEN = { width: 390, height: 844 }
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const BOARD = 'Board phone.excalidraw.md'
const ROWS = ['export', 'copy-png', 'find', 'library', 'grid', 'snap', 'view', 'canvas']
const CANVAS = '.excalidraw canvas.excalidraw__canvas.interactive'
const HOST = '.amx-boardhost'
const SHEET = '.mb-sheet, .bmc-sheet'
// What the Android host reports (dp), as mobile/scripts/phone-stage.cjs does for its 411-wide emulator, laid out for this width:
// status bar, the capsule row (58), the gesture bar, the dock's lane (80); plates = where the two capsules and the dock sit.
const STATUS = 24, NAV = 24
const LAYOUT = {
  floating: true, status: STATUS, top: STATUS + 58, bottom: NAV + 80,
  plates: [
    { id: 'left', x: 12, y: STATUS + 6, w: 168, h: 46 },
    { id: 'right', x: SCREEN.width - 12 - 98, y: STATUS + 6, w: 98, h: 46 },
    { id: 'dock', x: 12, y: SCREEN.height - NAV - 6 - 68, w: SCREEN.width - 24, h: 68 },
  ],
}
const API = /^\/(api|auth|account|shared|oauth|shop|pay|legal)(\/|$)/

const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function freePort() {
  if (process.env.BOARD_PHONE_PORT) return Promise.resolve(Number(process.env.BOARD_PHONE_PORT))
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)) })
  })
}

/** The renderer's own version stamp (`ForsionXuanRenderer = { version: "…"`). */
const STAMP = /(ForsionXuanRenderer\s*=\s*\{\s*version:\s*)"([^"]+)"/
function assetsVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ASSETS, 'version.json'), 'utf8')).version } catch { /* not there */ }
  try { return fs.readFileSync(path.join(ASSETS, 'renderer.js'), 'utf8').match(STAMP)?.[2] ?? null } catch { return null }
}

/** One handler for the whole page: Xuan assets from ASSETS, the backend answered just enough to get past the sign-in gate,
 *  everything else off-origin refused (the vite proxy would otherwise reach for a backend on 3001). */
async function routePage(page, origin) {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin && url.pathname.startsWith('/excalidraw/')) {
      const rel = decodeURIComponent(url.pathname.slice('/excalidraw/'.length))
      const file = path.join(ASSETS, rel)
      if (!file.startsWith(ASSETS + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' })
      const type = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' }[path.extname(file)] ?? 'application/octet-stream'
      let body = fs.readFileSync(file)
      // An unpublished build carries its own version; the host only runs a renderer stamped with the manifest's.
      if (rel === 'renderer.js') body = Buffer.from(body.toString('utf8').replace(STAMP, `$1"${MANIFEST_VERSION}"`))
      return route.fulfill({ status: 200, body, headers: { 'content-type': type } })
    }
    if (url.origin === origin && !API.test(url.pathname)) return route.continue()
    if (url.origin !== origin) return route.abort()
    const json = (data) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) })
    if (url.pathname.endsWith('/auth/me')) return json({ username: 'board', id: 'board' })
    if (url.pathname.endsWith('/health')) return json({ ok: true })
    // an empty account rather than a refused one: otherwise a "could not load the chat list" banner sits over the board's top
    if (url.pathname.endsWith('/agent/sessions')) return json({ sessions: [] })
    return route.abort()
  })
}

// The app's own module instance: the URL it loaded a source file from (see mobile/scripts/phone-stage.cjs moduleUrl).
const loaded = new Map()
const moduleUrl = (rel) => {
  const abs = path.resolve(MOBILE, rel)
  const p = abs.startsWith(MOBILE + path.sep) ? `/${path.relative(MOBILE, abs).split(path.sep).join('/')}` : `/@fs/${abs.split(path.sep).join('/').replace(/^\/+/, '')}`
  return loaded.get(p) || p
}
const MOD = {
  engine: () => moduleUrl('../lcl/engine/nativeChrome.ts'),
  host: () => moduleUrl('src/nativeChrome.ts'),
  ws: () => moduleUrl('../lcl/engine/singleColumnStore.ts'),
  nav: () => moduleUrl('../desktop/frontend/src/amadeusNav.ts'),
  draw: () => moduleUrl('../desktop/frontend/src/amadeus/store/drawingStore.ts'),
  format: () => moduleUrl('../desktop/shared/amadeus/excalidraw/format.ts'),
}

const rectOf = (page, sel) => page.evaluate((sel) => {
  const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length && e.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return r.width && r.height ? { x: r.x, y: r.y, w: r.width, h: r.height } : null
}, sel)
const visible = async (page, sel) => !!(await rectOf(page, sel))

/** The shell up, with the native chrome's stand-in installed (mobile/scripts/phone-stage.cjs installChrome): a page with nothing
 *  of its own in front (search, onboarding …) gets the plain layout; one level down the dock is away. */
async function shellUp(page) {
  await page.locator('.mb-shell').waitFor({ timeout: 180_000 })
  await page.evaluate(async ({ engineUrl, hostUrl, layout }) => {
    const engine = await import(/* @vite-ignore */ engineUrl)
    const host = await import(/* @vite-ignore */ hostUrl)
    const stage = (window.__stage = { engine, state: null })
    const plain = { floating: false, status: layout.status, top: 0, bottom: 0, plates: [] }
    const detail = { ...layout, bottom: 0, plates: layout.plates.filter((p) => p.id !== 'dock') }
    engine.installNativeChromeHost({ spaces: true, render(state) { stage.state = state; host.applyChromeLayout(state.mode !== 'shell' ? plain : state.leftBack ? detail : layout) } })
    host.applyChromeLayout(layout)
  }, { engineUrl: MOD.engine(), hostUrl: MOD.host(), layout: LAYOUT })
  await page.waitForFunction(() => document.querySelector('.mb-shell')?.hasAttribute('data-native-chrome') && !!window.__stage?.state, null, { timeout: 15_000 })
    .catch(() => { throw new Error('壳没接上原生顶栏的替身:从页面 import 到的引擎模块不是 app 那一份') })
  await page.waitForTimeout(800)
}
const chromeState = (page) => page.evaluate(() => window.__stage.state)
const chromeAction = async (page, name) => { await page.evaluate((x) => window.__stage.engine.dispatchNativeChromeAction(x), name); await page.waitForTimeout(500) }

/** Rows the page's More menu shows now: [{ id, on }] from either sheet (browser half-sheet or the web fallback). */
const sheetRows = (page) => page.evaluate(() => [
  ...[...document.querySelectorAll('[data-sheet-item^="page:"]')].map((el) => ({ id: el.getAttribute('data-sheet-item').slice('page:'.length), on: el.getAttribute('aria-pressed') === 'true', kind: 'browser-sheet' })),
  ...[...document.querySelectorAll('[data-page-action]')].map((el) => ({ id: el.getAttribute('data-page-action'), on: el.getAttribute('aria-pressed') === 'true', kind: 'web-more-sheet' })),
])
async function openMore(page) {
  await chromeAction(page, 'more')
  await page.waitForSelector(SHEET, { timeout: 5000 }).catch(() => {})
  await page.waitForTimeout(400)
}
/** Close the half-sheet by tapping its scrim above it (what a person does). */
async function closeSheet(page) {
  if (!(await visible(page, SHEET))) return
  await page.mouse.click(SCREEN.width / 2, 12)
  await page.waitForTimeout(400)
}
/** The board's grid as the store has it (detail only): the infinite canvas keeps it in the scene's appState, paper in settings. */
const gridOn = (page) => page.evaluate(async ({ url, board }) => {
  const { useDrawStore } = await import(/* @vite-ignore */ url)
  const store = useDrawStore.getState()
  const entry = Object.values(store.entries).find((e) => e?.path === board && e.settings)
  if (!entry) return null
  const scene = entry.identity ? store.seedFor(entry.identity) : null
  return { engine: scene?.appState?.gridModeEnabled ?? null, h: entry.settings.gridH, v: entry.settings.gridV }
}, { url: MOD.draw(), board: BOARD })

let shotPage = null
/** A delivery picture (BOARD_PHONE_SHOTS): pr3-page-<name>-<theme>.png. */
async function shot(name) {
  if (!SHOTS || !shotPage) return
  await shotPage.screenshot({ path: path.join(SHOTS, `pr3-page-${name}-${THEME}.png`) })
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
  const have = assetsVersion()
  console.log(`Xuan 构建:${ASSETS}(构建版本 ${have ?? '?'},node_modules manifest ${MANIFEST_VERSION}${have && have !== MANIFEST_VERSION ? ';供给时把 renderer.js 的版本戳改成 manifest 的' : ''})`)
  // Fail here, not as a canvas that never comes: the stamp must be where the rewrite looks for it.
  let stamped = null
  try { stamped = fs.readFileSync(path.join(ASSETS, 'renderer.js'), 'utf8').match(STAMP)?.[2] ?? null } catch { /* no renderer.js */ }
  if (!stamped) {
    console.error(`FAIL  ${ASSETS}/renderer.js 里找不到版本戳(ForsionXuanRenderer = { version: "…" }):不是 Xuan 的 assets 目录,或构建改了这一行的写法`)
    process.exit(1)
  }

  const port = await freePort()
  const origin = `http://localhost:${port}`
  const { createServer } = await import(pathToFileURL(path.join(MOBILE, 'node_modules/vite/dist/node/index.js')).href)
  // mobile/package.json declares @forsion/xuan, but a checkout whose mobile node_modules predates it cannot resolve the two files
  // mobile/src imports (src/plugins/bundledXuan.ts: manifest.json, main.js?raw). Hand those two over as desktop's copy — the same
  // package, the same pin — as plain file ids. Not an alias: an alias into node_modules gets main.js?raw prebundled as a JS dependency
  // (broken: "ctx is not defined", the page never boots), and a package-wide alias breaks desktop's own `@forsion/xuan/geometry`.
  const plugins = fs.existsSync(path.join(MOBILE, 'node_modules/@forsion/xuan/manifest.json')) ? [] : [{
    name: 'board-phone:xuan-for-mobile', enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !importer.startsWith(MOBILE + path.sep) || importer.includes(`${path.sep}node_modules${path.sep}`)) return null
      const m = source.match(/^@forsion\/xuan\/(manifest\.json|main\.js)(\?.*)?$/)
      return m ? path.join(XUAN_PKG, m[1]) + (m[2] ?? '') : null
    },
  }]
  if (plugins.length) console.log('mobile/node_modules 没有 @forsion/xuan:mobile/src 要的那两个文件由台架指到 desktop 那份(同一个钉住的版本)')
  const server = await createServer({
    root: MOBILE, configFile: path.join(MOBILE, 'vite.config.ts'), logLevel: 'error',
    server: { port, strictPort: true, host: 'localhost' }, plugins,
  })
  await server.listen()
  console.log(`mobile vite:${origin}/`)

  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const errors = []
  try {
    const ctx = await browser.newContext({ viewport: SCREEN, screen: SCREEN, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA, locale: 'zh-CN', colorScheme: THEME })
    await ctx.addInitScript((dark) => {
      try {
        localStorage.setItem('forsion_tangu_onboarding_done', '1')
        localStorage.setItem('forsion_token', 'board-phone')
        localStorage.setItem('amadeus_vault_mode', 'local')
        if (dark) localStorage.setItem('forsion_theme_pref', 'dark')
      } catch { /* private mode */ }
    }, THEME === 'dark')
    // A context's first page sometimes comes up without touch emulation (mobile/scripts/phone-stage.cjs): open another then.
    let page = await ctx.newPage()
    if (!(await page.evaluate(() => navigator.maxTouchPoints))) { const first = page; page = await ctx.newPage(); await first.close() }
    shotPage = page
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && /version mismatch/i.test(m.text())) errors.push(m.text()) })
    page.on('request', (r) => { const u = new URL(r.url()); if (/\.(tsx?|jsx?)$/.test(u.pathname)) loaded.set(u.pathname, u.pathname + u.search) })
    await routePage(page, origin)
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await shellUp(page)

    // ── P0 两边都认手机形态 ──
    const form = await page.evaluate(() => ({
      ua: /Android/.test(navigator.userAgent), short: Math.min(screen.width, screen.height), touch: navigator.maxTouchPoints,
      chrome: document.querySelector('.mb-shell')?.hasAttribute('data-native-chrome') ?? false,
      wide: document.querySelector('.mb-shell')?.hasAttribute('data-wide') ?? null, dock: (window.__stage.state.spaces || []).length,
    }))
    check('P0 手机形态:Android UA、屏幕短边 < 600、有触摸、壳接上原生顶栏(画 Dock)、不是宽屏', form.ua && form.short < 600 && form.touch > 0 && form.chrome && form.dock > 0 && !form.wide, JSON.stringify(form))

    // ── 种一块白板(带一个实心矩形,S6 点它),重开页面让库冷读到它 ──
    await page.evaluate(async ({ url, board }) => {
      const { blankDrawing } = await import(/* @vite-ignore */ url)
      const rect = { id: 'bp-rect', type: 'rectangle', x: 40, y: 40, width: 200, height: 140, angle: 0, strokeColor: '#1e1e1e', backgroundColor: '#a5d8ff',
        fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 7,
        version: 1, versionNonce: 7, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, index: 'a0' }
      const scene = { type: 'excalidraw', version: 2, source: 'Forsion Amadeus', elements: [rect], appState: { gridSize: null, viewBackgroundColor: 'transparent' } }
      await window.amadeus.writeDrawing(board, blankDrawing(JSON.stringify(scene)))
    }, { url: MOD.format(), board: BOARD })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await shellUp(page)

    // ── 进笔记 Space、开这块白板(主区 = 第二层)──
    await page.evaluate(async ({ engineUrl, navUrl, wsUrl, board }) => {
      const engine = await import(/* @vite-ignore */ engineUrl)
      engine.dispatchNativeChromeSpace('amadeus')
      await new Promise((r) => setTimeout(r, 900))
      ;(await import(/* @vite-ignore */ navUrl)).openDrawing(board)
      await new Promise((r) => setTimeout(r, 300))
      // 两级导航:列表层还开着就收起,落到主区那一层(点列表行时壳自己做的那一步)
      const { useWorkspace } = await import(/* @vite-ignore */ wsUrl)
      if (useWorkspace.getState().leftVisible) useWorkspace.getState().toggleSidebar('left')
    }, { engineUrl: MOD.engine(), navUrl: MOD.nav(), wsUrl: MOD.ws(), board: BOARD })
    const canvasUp = await page.waitForSelector(CANVAS, { timeout: 60_000 }).then(() => true).catch(() => false)
    await page.waitForTimeout(1200)
    const mismatch = errors.find((e) => /version mismatch/i.test(e))
    if (mismatch) check('Xuan 构建版本和宿主钉的 manifest 对上(不是旧 / 新的问题,是台架供给的问题)', false, mismatch)
    check('白板画布挂上了(主区、手机形态)', canvasUp, canvasUp ? '' : `没等到画布;nav=${await page.evaluate(() => document.querySelector('.mb-shell')?.getAttribute('data-nav'))}`)
    await page.screenshot({ path: path.join(OUT, '1-board.png') })

    // ── S9 贴边起笔 ──
    if (await visible(page, '.amx-toolbar[data-phone]')) {
      const cdp = await ctx.newCDPSession(page)
      const sides = () => page.evaluate(async (url) => { const ws = (await import(/* @vite-ignore */ url)).useWorkspace.getState(); return { left: ws.leftVisible, right: ws.rightVisible } }, MOD.ws())
      const tool = async (id) => { await page.locator(`.amx-toolbar[data-phone] [data-tool="${id}"]`).tap(); await page.waitForTimeout(300) }
      /** Drag from x0 and say how far the page had moved near the end of it. */
      const drag = async (x0, y0, dx) => {
        const at = (i) => [{ x: x0 + dx * i, y: y0 + Math.sin(i / 3) * 8, id: 1 }]
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
        for (let i = 1; i <= 36; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) }); await page.evaluate(() => new Promise((r) => requestAnimationFrame(r))) }
        const moved = await page.evaluate(() => Math.round(document.querySelector('.mb-main').getBoundingClientRect().x))
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await page.waitForTimeout(600)
        return moved
      }
      await tool('freedraw')
      const ink = [await drag(12, 430, 6), await drag(378, 520, -6)]
      const after = await sides()
      const strokes = await page.evaluate(async ({ url, board }) => {
        const store = (await import(/* @vite-ignore */ url)).useDrawStore.getState()
        const entry = Object.values(store.entries).find((e) => e?.path === board && e.identity)
        return (store.seedFor(entry.identity)?.elements ?? []).filter((e) => e.type === 'freedraw').map((e) => Math.round(e.width))
      }, { url: MOD.draw(), board: BOARD })
      check('S9 画笔工具下贴着左右边起笔:两笔都写全,页面不动、抽屉不出来', ink.every((x) => x === 0) && !after.left && !after.right && strokes.length === 2 && strokes.every((w) => Math.abs(w - 216) < 6), JSON.stringify({ pageMoved: ink, after, strokes }))
      await tool('hand')
      const hand = await drag(12, 430, 6)
      const opened = await sides()
      check('S9 抓手工具下左缘照旧拖得出侧边', hand > 100 && opened.left, JSON.stringify({ pageMoved: hand, opened }))
      if (opened.left) { await page.evaluate(async (url) => (await import(/* @vite-ignore */ url)).useWorkspace.getState().toggleSidebar('left'), MOD.ws()); await page.waitForTimeout(600) }
      await tool('selection')
    }

    // ── S5 右栏抽屉:开得出来,没有素材库标签(不看 Xuan 版本,先跑)──
    const rightBtn = !!(await chromeState(page)).right
    let s5 = null
    if (rightBtn) {
      await chromeAction(page, 'right')
      await page.waitForTimeout(300)
      s5 = await page.evaluate(async (url) => {
        const ws = (await import(/* @vite-ignore */ url)).useWorkspace.getState()
        return { open: ws.rightVisible, types: ws.rightLeaves.map((l) => l.type), drawer: !!document.querySelector('.mb-drawer--right.open') }
      }, MOD.ws())
      await page.screenshot({ path: path.join(OUT, '3-right.png') })
      if (s5.open) { await page.evaluate(async (url) => (await import(/* @vite-ignore */ url)).useWorkspace.getState().toggleSidebar('right'), MOD.ws()); await page.waitForTimeout(600) }
    }
    check('S5 手机上右栏抽屉开得出来(顶栏右栏钮),白板不带素材库标签', rightBtn && !!s5 && s5.open && !s5.types.includes('board-library'), JSON.stringify({ rightBtn, ...s5 }))

    // 台架自检(不计分):「⋯」那一下开得出半屏、点遮罩收得起。旧 Xuan 的白板页没有自己的行(more:false),壳的 openMore
    // 这时直接早退、不开空半屏 —— 那就只记一笔跳过。
    if ((await chromeState(page)).more !== false) {
      await openMore(page)
      const opened = await visible(page, SHEET)
      const kinds = [...new Set((await sheetRows(page)).map((r) => r.kind))]
      await closeSheet(page)
      console.log(`INFO  台架自检:派 more 后半屏开了=${opened}(页面行:${kinds.join(',') || '无'});点遮罩后收起=${!(await visible(page, SHEET))}`)
    } else console.log('INFO  台架自检:这一页没有「⋯」(状态 more:false,壳不开空半屏),跳过')

    // ── S0 新版画布 ──
    const s0 = await page.evaluate((HOST) => {
      const h = document.querySelector(HOST)
      return { host: !!h, phone: h?.hasAttribute('data-phone') ?? false, shell: h?.getAttribute('data-shell') ?? null }
    }, HOST)
    const fresh = s0.phone && s0.shell === 'page'
    if (EXPECT_OLD) {
      check('C0 旧画布:没有 data-shell="page"', !!s0.host && !fresh, JSON.stringify(s0))
      const oldBurger = await visible(page, '.excalidraw .main-menu-trigger, .excalidraw [data-testid="main-menu-trigger"]')
      check('C1 旧画布:自己的汉堡钮还在', oldBurger)
      let oldRows = []
      const oldMore = (await chromeState(page)).more !== false
      if (oldMore) { await openMore(page); oldRows = await sheetRows(page); await closeSheet(page) }
      const boardRows = oldRows.map((r) => r.id).filter((id) => ROWS.includes(id))
      check('C2 旧画布:页面「⋯」里没有画布那批行', !boardRows.length, oldMore ? `画布行:${boardRows.join(',') || '无'}` : '顶栏没有「⋯」(状态 more:false)')
      return
    }
    check('S0 新版画布:.amx-boardhost[data-phone][data-shell="page"](只有带手机外壳的 Xuan 才有)', fresh, JSON.stringify(s0))
    if (!fresh) {
      const burger = await visible(page, '.excalidraw .main-menu-trigger, .excalidraw [data-testid="main-menu-trigger"]')
      for (const n of ['S1 画布汉堡钮藏掉', 'S2 页面「⋯」列出画布菜单那批行', 'S3 「网格」翻转画布网格、勾跟着变', 'S4 底部工具岛 7 + 1',
        'S7 「画布与纸张」抽屉', 'S8 素材库侧栏', 'S6 选中形状出抽屉']) check(n, false, `无新版画布(画布汉堡钮${burger ? '还在' : '不在'})`)
      return
    }

    // ── S1 汉堡钮 ──
    const burger = await visible(page, '.excalidraw .main-menu-trigger, .excalidraw [data-testid="main-menu-trigger"]')
    const libBtn = await visible(page, '.excalidraw .sidebar-trigger, .excalidraw .default-sidebar-trigger')
    check('S1 画布自己的汉堡钮(.main-menu-trigger)不可见', !burger, `素材库钮${libBtn ? '还在' : '不在'}`)
    await shot('1-board')

    // ── S2 页面「⋯」 ──
    const moreBtn = (await chromeState(page)).more !== false
    let rows = []
    if (moreBtn) {
      await openMore(page)
      rows = await sheetRows(page)
      await page.screenshot({ path: path.join(OUT, '2-more.png') })
    }
    const ids = rows.map((r) => r.id)
    const missing = ROWS.filter((id) => !ids.includes(id))
    check('S2 页面「⋯」开出半屏,列出画布菜单那批行', moreBtn && !missing.length,
      moreBtn ? `行:${ids.join(',') || '(无)'};缺:${missing.join(',') || '无'};半屏:${[...new Set(rows.map((r) => r.kind))].join(',') || '?'}` : '顶栏没有「⋯」(状态 more:false)')

    // ── S3 网格 ──
    if (ids.includes('grid')) {
      const before = await gridOn(page)
      const rowBefore = rows.find((r) => r.id === 'grid').on
      await page.click(`[data-sheet-item="page:grid"], [data-page-action="grid"]`)
      await page.waitForTimeout(700)
      const after = await gridOn(page)
      await closeSheet(page)
      await openMore(page)
      const rowAfter = (await sheetRows(page)).find((r) => r.id === 'grid')?.on
      await shot('2-more') // 网格那一行此刻带勾
      // 勾 = 画布自己的网格模型(Xuan useBoardGrid 的 model.on),每次开菜单现取:翻了 = 开关真翻了、且「⋯」读到的是新值。
      // 存储那边(无限画布 = 场景 appState.gridModeEnabled,纸张 = 设置 gridH / gridV)只作旁证:场景写盘有防抖,不拿它判。
      check('S3 点「网格」:画布网格开关翻转,再开「⋯」那行的勾跟着变', rowAfter !== undefined && rowAfter !== rowBefore, JSON.stringify({ rowBefore, rowAfter, before, after }))
      // 复原,别把网格留给后面几条
      await page.click(`[data-sheet-item="page:grid"], [data-page-action="grid"]`)
      await page.waitForTimeout(500)
    } else check('S3 「网格」翻转画布网格、勾跟着变', false, '半屏里没有 grid 行')
    await closeSheet(page)

    // ── S4 底部工具岛 ──
    const s4 = await page.evaluate(() => {
      const bar = [...document.querySelectorAll('.amx-toolbar[data-phone]')].find((e) => e.getClientRects().length)
      if (!bar) return null
      const shown = (q) => [...bar.querySelectorAll(q)].filter((e) => e.getClientRects().length)
      const r = bar.getBoundingClientRect()
      return { tools: shown('[data-tool]').map((e) => e.getAttribute('data-tool')), more: shown('[data-more]').length, bottom: Math.round(innerHeight - r.bottom) }
    })
    check('S4 底部工具岛 .amx-toolbar[data-phone]:7 颗 [data-tool] + 1 颗 [data-more]', !!s4 && s4.tools.length === 7 && s4.more === 1, JSON.stringify(s4))

    // ── S7 「画布与纸张」抽屉 ──
    const runRow = async (id) => { await openMore(page); await page.click(`[data-sheet-item="page:${id}"], [data-page-action="${id}"]`); await page.waitForTimeout(900) }
    if (ids.includes('canvas')) {
      // 先开右栏抽屉(手机上顶栏「⋯」这时还点得到):行一跑,抽屉得先收起,画布自己的抽屉才不压在它底下
      if ((await chromeState(page)).right) { await chromeAction(page, 'right'); await page.waitForTimeout(400) }
      const rightOpen = async () => page.evaluate(async (url) => (await import(/* @vite-ignore */ url)).useWorkspace.getState().rightVisible, MOD.ws())
      const rightBefore = await rightOpen()
      await runRow('canvas')
      const s7 = await rectOf(page, '[data-testid="board-phone-canvas"]')
      const rightAfter = await rightOpen()
      check('S7 右栏开着时「⋯」→「画布与纸张」:右栏先收起,出 [data-testid="board-phone-canvas"] 底部抽屉', !!s7 && rightBefore && !rightAfter, JSON.stringify({ rightBefore, rightAfter, sheet: s7 }))
      await shot('3-canvas')
      // S7b:手机档的引擎取色器只有一颗触发钮,点开才是色板 —— 浮层得在抽屉之上,点得到
      const trig = await rectOf(page, '[data-testid="board-phone-canvas"] .color-picker-container button')
      let s7b = { trigger: !!trig }
      if (trig) {
        await page.touchscreen.tap(trig.x + trig.w / 2, trig.y + trig.h / 2)
        await page.waitForTimeout(600)
        s7b = { ...s7b, ...(await page.evaluate(() => {
          const sw = [...document.querySelectorAll('.color-picker-content--default .color-picker__button')].find((e) => e.getClientRects().length)
          if (!sw) return { swatches: 0 }
          const r = sw.getBoundingClientRect()
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return { swatches: document.querySelectorAll('.color-picker-content--default .color-picker__button').length, onTop: !!hit && (hit === sw || sw.contains(hit)) }
        })) }
        await page.screenshot({ path: path.join(OUT, '3b-canvas-picker.png') })
        await shot('3b-canvas-picker')
        await page.keyboard.press('Escape')
        await page.waitForTimeout(400)
      }
      check('S7b 抽屉里点画布背景:完整色板浮层出来、在抽屉之上', !!s7b.swatches && s7b.onTop === true, JSON.stringify(s7b))
      const grip = await rectOf(page, '[data-testid="board-phone-canvas"] .amx-sheet-grip')
      if (grip) { await page.touchscreen.tap(grip.x + grip.w / 2, grip.y + grip.h / 2); await page.waitForTimeout(500) }
    } else check('S7 「⋯」→「画布与纸张」底部抽屉', false, '半屏里没有 canvas 行')

    // ── S8 素材库 ──
    const LIB = '.excalidraw .layer-ui__library, .excalidraw .library-menu'
    if (ids.includes('library')) {
      await runRow('library')
      const s8 = await rectOf(page, LIB)
      check('S8 「⋯」→「素材库」:出引擎自己的素材库侧栏', !!s8, JSON.stringify(s8))
      await shot('4-library')
      if (await visible(page, LIB)) { await runRow('library'); await page.waitForTimeout(300) } // 同一行再点一下收起
      if (await visible(page, LIB)) { await page.keyboard.press('Escape'); await page.waitForTimeout(400) }
    } else check('S8 「⋯」→「素材库」侧栏', false, '半屏里没有 library 行')

    // ── S6 选中形状 → 抽屉 ──
    const box = await rectOf(page, CANVAS)
    let s6 = { tapped: null, drawer: false }
    if (box) {
      // 先拿选择工具(手机工具岛的缺省工具不一定是它),再点画布中间:打开时按内容适配,唯一那个实心矩形落在正中
      const sel = await rectOf(page, '.amx-toolbar[data-phone] [data-tool="selection"]')
      if (sel) { await page.touchscreen.tap(sel.x + sel.w / 2, sel.y + sel.h / 2); await page.waitForTimeout(300) }
      await page.touchscreen.tap(box.x + box.w / 2, box.y + box.h / 2)
      await page.waitForTimeout(600)
      s6 = { tapped: 'touch', drawer: await visible(page, '[data-testid="board-phone-drawer"]') }
      if (!s6.drawer) {
        // 视口可能被还原 / 适配挪过:全选(画布里只有这一个形状)
        await page.keyboard.press('ControlOrMeta+a')
        await page.waitForTimeout(600)
        s6 = { tapped: 'select-all', drawer: await visible(page, '[data-testid="board-phone-drawer"]') }
      }
      s6.page = await page.evaluate(() => document.querySelector('[data-testid="board-phone-drawer"]')?.getAttribute('data-page') ?? null)
      await page.screenshot({ path: path.join(OUT, '4-drawer.png') })
    }
    check('S6 选中一个形状后出 [data-testid="board-phone-drawer"]', s6.drawer, JSON.stringify(s6))
  } finally {
    const other = errors.filter((e) => !/version mismatch/i.test(e))
    if (other.length) console.log(`  [pageerror] ${other.slice(0, 5).join(' | ')}`)
    console.log(`截图:${OUT}`)
    await browser.close().catch(() => {})
    await server.close().catch(() => {})
  }
}

main().then(() => {
  const bad = results.filter((r) => !r.ok)
  console.log(bad.length ? `\n${bad.length} 项失败` : `\n${results.length}/${results.length} 通过`)
  process.exit(bad.length ? 1 : 0)
}, (e) => {
  console.error(e)
  process.exit(1)
})
