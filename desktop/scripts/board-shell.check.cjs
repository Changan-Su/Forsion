// 白板外壳 B + D 的宿主那半(harness ?board-shell = 真 AmadeusDrawingView + 一条假右栏)。
// ?board(board-live.check.cjs)直挂画布、不传 registerShell —— 那是无外壳路径(笔记里的嵌入卡同此),那边点
// main-menu-trigger 的几条照旧测它;这里测白板文件视图那条:
//   S0 句柄到了(只有带外壳的 Xuan 才注册)。旧 Xuan 这条红 = 整支的负对照;后面各条在没句柄时一并记红。
//   S1 头行「⋯」在,画布自己的汉堡钮藏掉。
//   S2 头行叠在工具岛那条带上(界面缩放 1 / 1.1):竖直中线对齐、不另占高度。负对照:抹掉量出来的 top,同一判据要红。
//   S3 「⋯」开 / 关画布菜单:下拉在「⋯」下方、右缘对齐;再点「⋯」关上(外部点击别和它打架);Esc 关上。
//   S4 选区浮条:按住拖时不出、松手才出;点空白收起。
//   S5 四边「+」(.amx-plus[data-dir=up|right|down|left]):单选矩形四边各一个;点右边那个 = 多一个框 + 一支箭头,一次 ⌘Z 两个都撤掉。
//   S6 右栏属性:浮条「⋯」开临时 View、引擎面板画进右栏;用户点 × 关 = 记下 dismissed。
//   S7 素材库标签挂上 Xuan 的界面;两块白板时跟最近按下的那块(&two),来回各切一次。
//   S8 窄 leaf:头行不压住工具岛(先收「共享」,再挪到条带正下方)。
//   S9 ⌥/ 统计面板看得见:在白板里、头行下面(按 elementFromPoint 判,不只看矩形)。外壳态把它从 fixed 收回白板时,
//      父元素 .mobile-misc-tools-container 只剩 1×2px 且 overflow:hidden,整块被裁掉(12-11 真窗口回归)。
//
// 用法:HARNESS_URL=http://localhost:<端口>/harness.html npm run check:boardshell(自带起停 vite;端口被别的检出占着会测错树)
//   XUAN_ASSETS=<目录>:改用该目录里的 Xuan 构建(同 public/excalidraw 的布局),不动 public/ —— 负对照用旧版:
//   node build/copy-excalidraw-assets.cjs --out <临时目录> 拷出 node_modules 里那份,再指过来,S0 起应整片红。
// 手机单列壳那半(页面「⋯」接画布菜单,shellMode 'page'):board-phone.check.cjs(npm run check:boardphone,载具是 mobile 的 Web 入口)。
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const BASE = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const ASSETS = process.env.XUAN_ASSETS
const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}
const CANVAS = '.excalidraw canvas.excalidraw__canvas.interactive'
const MORE = '.amx-drawhead [data-board-more]'
const ISLAND = '.excalidraw .App-menu_top .App-toolbar'
const MENU = '.dropdown-menu.main-menu'
const SELBAR = '.ui-popover.selbar'
const PROPS_BTN = `${SELBAR} [data-testid="board-floatbar-more"]`
const PLUS = '.amx-plus[data-dir]'

async function serveAssets(page) {
  if (!ASSETS) return
  const origin = new URL(BASE).origin
  await page.route((url) => url.origin === origin && url.pathname.startsWith('/excalidraw/'), (route) => {
    const rel = decodeURIComponent(new URL(route.request().url()).pathname.slice('/excalidraw/'.length))
    const file = path.join(ASSETS, rel)
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' })
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' }[path.extname(file)] ?? 'application/octet-stream'
    return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { 'content-type': type } })
  })
}

async function open(browser, query, viewport = { width: 1300, height: 800 }) {
  const page = await browser.newPage({ locale: 'zh-CN', viewport, deviceScaleFactor: 1 })
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  await serveAssets(page)
  await page.goto(`${BASE}?board-shell${query}`)
  await page.waitForSelector(CANVAS, { timeout: 30000 })
  await page.waitForTimeout(700)
  return page
}

const rectOf = (page, sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel)
  if (!el || !el.getClientRects().length) return null
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }
}, sel)
const visible = async (page, sel) => !!(await rectOf(page, sel))
const hasShell = (page) => page.evaluate(() => !!window.__boardShell?.front())
const elements = (page, i = 0) => page.evaluate((i) => window.__boardShell.elements(i), i)

/** 头行与工具岛的竖直中线差(屏幕 px),以及「不另占高度」的两样:画布顶 == 视图顶、画布高 == 视图高。 */
const band = (page) => page.evaluate(({ MORE, ISLAND }) => {
  const r = (s) => document.querySelector(s)?.getBoundingClientRect()
  const more = r(MORE)
  const isle = r(ISLAND)
  const view = r('.amx-drawview')
  const draw = r('.amx-drawview .amx-draw')
  if (!more || !isle || !view || !draw) return null
  const mid = (x) => x.top + x.height / 2
  // ⋯ 的中心点真的点得到它自己(没被画布的层压住)
  const hit = document.elementFromPoint(more.left + more.width / 2, more.top + more.height / 2)
  return {
    dy: +(mid(more) - mid(isle)).toFixed(2), drawTop: +(draw.top - view.top).toFixed(2), drawH: +(draw.height - view.height).toFixed(2),
    clear: more.left - isle.right, hit: !!hit?.closest('[data-board-more]'), fit: document.querySelector('.amx-drawhead')?.getAttribute('data-fit'),
  }
}, { MORE, ISLAND })

async function setZoom(page, z) {
  await page.evaluate((z) => { document.body.style.zoom = z === 1 ? '' : String(z); window.dispatchEvent(new Event('forsion:uizoom')) }, z)
  await page.waitForTimeout(450)
}

/** 画一个矩形(选中态松手),返回它的屏幕框。 */
async function drawRect(page, box, x, y, w = 140, h = 90) {
  await page.mouse.click(box.x + box.w - 60, box.y + box.h - 140) // 焦点给画布(空白处)
  await page.keyboard.press('Escape')
  await page.keyboard.press('r')
  await page.mouse.move(box.x + x, box.y + y)
  await page.mouse.down()
  await page.mouse.move(box.x + x + w, box.y + y + h, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(350)
  return { x: box.x + x, y: box.y + y, w, h }
}

;(async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  let p = await open(browser, '')

  // ── S0 句柄 ──
  const shell = await hasShell(p)
  check('S0 白板文件视图拿到了外壳句柄(只有带外壳的 Xuan 才有)', shell,
    shell ? '' : `没有句柄:旧 Xuan / 没传 registerShell;画布汉堡钮${(await visible(p, '.excalidraw [data-testid="main-menu-trigger"]')) ? '还在' : '不在'}`)
  if (!shell) {
    // 负对照模式:后面每条都依赖句柄,照实记红,不白等超时
    for (const n of ['S1 头行「⋯」在、画布汉堡钮藏掉', 'S2 头行与工具岛同一条带', 'S3 「⋯」开关画布菜单', 'S4 选区浮条松手才出',
      'S5 四边「+」建框 + 箭头、一次撤销', 'S6 右栏属性', 'S7 素材库标签', 'S8 窄 leaf 头行不压工具岛']) check(n, false, '无句柄')
    await finish(browser)
    return
  }

  // ── S1 头行 ──
  const s1 = await p.evaluate(() => ({
    more: !!document.querySelector('.amx-drawhead [data-board-more]')?.getClientRects().length,
    share: !!document.querySelector('.amx-drawhead .amx-drawhead-share')?.getClientRects().length,
    burger: !!document.querySelector('.excalidraw [data-testid="main-menu-trigger"]')?.getClientRects().length,
    shellAttr: !!document.querySelector('.amx-boardhost[data-shell]'),
  }))
  check('S1 头行有「⋯」和「共享」', s1.more && s1.share, JSON.stringify(s1))
  check('S1 画布自己的汉堡钮藏掉了(外壳态)', !s1.burger && s1.shellAttr, JSON.stringify(s1))

  // ── S2 同一条带、不另占高度 ──
  for (const z of [1, 1.1]) {
    await setZoom(p, z)
    const b = await band(p)
    check(`S2 zoom=${z} 头行与工具岛竖直中线对齐(≤1.5px)`, !!b && Math.abs(b.dy) <= 1.5, JSON.stringify(b))
    check(`S2 zoom=${z} 不另占高度:画布从视图顶起、等高`, !!b && Math.abs(b.drawTop) <= 0.5 && Math.abs(b.drawH) <= 0.5, JSON.stringify(b))
    check(`S2 zoom=${z} 「⋯」中心点得到它自己、在工具岛右边`, !!b && b.hit && b.clear >= 4, JSON.stringify(b))
  }
  // 负对照:抹掉量出来的 top(落回 CSS 的 12px),同一判据在 1.1 下必须红 —— 否则上面那条是空转的
  const neg = await p.evaluate(() => { const h = document.querySelector('.amx-drawhead'); const keep = h.style.top; h.style.top = ''; return keep })
  const nb = await band(p)
  check('S2 负对照:不按工具岛量(固定 12px)时 1.1 下中线就对不上', !!nb && Math.abs(nb.dy) > 1.5, JSON.stringify(nb))
  await p.evaluate((keep) => { document.querySelector('.amx-drawhead').style.top = keep }, neg)
  await setZoom(p, 1)

  // ── S3 「⋯」开关菜单 ──
  await p.click(MORE)
  await p.waitForTimeout(400)
  const more = await rectOf(p, MORE)
  const menu = await rectOf(p, MENU)
  check('S3 点「⋯」开出画布菜单', !!menu, JSON.stringify(menu))
  check('S3 菜单在「⋯」下方、右缘对齐(±6px)', !!menu && !!more && menu.y >= more.b - 1 && menu.y - more.b <= 12 && Math.abs(menu.r - more.r) <= 6,
    JSON.stringify({ more, menu }))
  await p.click(MORE)
  await p.waitForTimeout(400)
  check('S3 再点「⋯」关上(没被外部点击关了又开)', !(await visible(p, MENU)))
  await p.click(MORE)
  await p.waitForTimeout(300)
  const reopened = await visible(p, MENU)
  await p.keyboard.press('Escape')
  await p.waitForTimeout(300)
  check('S3 第三次点开、Esc 关上', reopened && !(await visible(p, MENU)), `reopened=${reopened}`)

  // ── S4 浮条 ──
  const box = await rectOf(p, '.amx-drawview .excalidraw')
  const r1 = await drawRect(p, box, 320, 260)
  check('S4 画完(松手、选中)出浮条', await visible(p, SELBAR))
  // 按住拖:拖动中不出,松手再出
  await p.mouse.move(r1.x + r1.w / 2, r1.y + r1.h / 2)
  await p.mouse.down()
  await p.mouse.move(r1.x + r1.w / 2 + 60, r1.y + r1.h / 2 + 30, { steps: 6 })
  await p.waitForTimeout(150)
  const during = await visible(p, SELBAR)
  await p.mouse.up()
  await p.waitForTimeout(350)
  const after = await visible(p, SELBAR)
  check('S4 按住拖时浮条不在、松手回来', !during && after, `拖动中=${during} 松手后=${after}`)
  await p.mouse.click(box.x + box.w - 60, box.y + box.h - 140)
  await p.waitForTimeout(300)
  check('S4 点空白收起浮条', !(await visible(p, SELBAR)))

  // ── S5 四边「+」 ──
  const r2 = { x: r1.x + 60, y: r1.y + 30, w: r1.w, h: r1.h } // 拖过一次,框在这里
  await p.mouse.click(r2.x + 2, r2.y + r2.h / 2) // 点描边选中(矩形默认透明填充,点中心点不中)
  await p.waitForTimeout(350)
  const sides = await p.evaluate((PLUS) => [...document.querySelectorAll(PLUS)].filter((e) => e.getClientRects().length).map((e) => e.getAttribute('data-dir')).sort(), PLUS)
  check('S5 单选矩形时四边各一个「+」', sides.join() === 'down,left,right,up', JSON.stringify(sides))
  const before = (await elements(p)).length
  if (sides.includes('right')) {
    await p.click(`${PLUS}[data-dir="right"]`)
    await p.waitForTimeout(500)
    await p.keyboard.press('Escape') // 新框可能进了改字
    await p.waitForTimeout(250)
    const els = await elements(p)
    const added = els.slice(before)
    check('S5 点右边「+」= 多一个框 + 一支箭头', els.length === before + 2 && added.some((e) => e.type === 'arrow') && added.some((e) => e.type === 'rectangle'),
      `之前 ${before} 个,之后 ${els.length} 个:${added.map((e) => e.type).join(',')}`)
    await p.keyboard.press('ControlOrMeta+z')
    await p.waitForTimeout(400)
    const undone = (await elements(p)).length
    check('S5 一次 ⌘Z 把新框和箭头一起撤掉', undone === before, `撤销后 ${undone} 个(该回到 ${before})`)
  } else check('S5 点右边「+」建框 + 箭头、一次撤销', false, '没有「+」')

  // ── S6 右栏属性 ──
  await p.mouse.click(r2.x + 2, r2.y + r2.h / 2)
  await p.waitForTimeout(350)
  const propsBtn = await visible(p, PROPS_BTN)
  check('S6 浮条上有「⋯」(完整属性)', propsBtn)
  if (propsBtn) {
    await p.click(PROPS_BTN)
    await p.waitForTimeout(600)
    const s6 = await p.evaluate(() => ({
      ext: !!document.querySelector('.bsh-props .wb-extend'),
      panel: !!document.querySelector('.amx-boardprops .amx-props-host .selected-shape-actions'),
      left: !!document.querySelector('.amx-drawview .excalidraw .selected-shape-actions')?.getClientRects().length,
    }))
    check('S6 右栏开出临时 View,引擎完整属性画在里面', s6.ext && s6.panel, JSON.stringify(s6))
    check('S6 画布左侧那块属性不再出', !s6.left, JSON.stringify(s6))
    // 画布上的 Esc 是「取消选中 / 退出工具」,不是用户关右栏:面板留着、变空态,也不记 dismissed
    // (负对照:宿主不拦时,临时 View 的宿主把这一下 Esc 当成用户关掉 —— 面板没了、dismissed=1,修之前实测如此)
    await p.mouse.click(r2.x + r2.w / 2, r2.y + r2.h + 120)
    await p.mouse.click(r2.x + 2, r2.y + r2.h / 2)
    await p.waitForTimeout(300)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(400)
    const s6e = await p.evaluate(() => ({
      ext: !!document.querySelector('.bsh-props .wb-extend'), dismissed: window.__boardShell.dismissed(),
      empty: !!document.querySelector('.amx-boardprops .amx-props-empty')?.getClientRects().length,
      panel: !!document.querySelector('.amx-boardprops .selected-shape-actions'),
    }))
    check('S6 画布上按 Esc 取消选中:右栏属性留着、成空态、不记 dismissed', s6e.ext && !s6e.dismissed && s6e.empty && !s6e.panel, JSON.stringify(s6e))
    await p.click('.bsh-props .wb-extend-close')
    await p.waitForTimeout(400)
    const s6b = await p.evaluate(() => ({ ext: !!document.querySelector('.bsh-props .wb-extend'), dismissed: window.__boardShell.dismissed() }))
    check('S6 用户点 × 关掉 = 记下(dismissed=1),面板收起', !s6b.ext && s6b.dismissed === '1', JSON.stringify(s6b))
  } else check('S6 右栏属性', false, '浮条上没有 props')

  // ── S7 素材库标签 ──
  const lib = await p.evaluate(() => { const el = document.querySelector('.amx-boardlib[data-board-library]'); return el ? { leaf: el.getAttribute('data-board-library'), xuan: !!el.querySelector('[data-testid="board-library"]') } : null })
  check('S7 素材库标签挂上了 Xuan 的素材库(跟着 board-0)', !!lib && lib.leaf === 'board-0' && lib.xuan, JSON.stringify(lib))

  // ── S9 ⌥/ 统计面板 ──
  await p.mouse.click(box.x + box.w - 60, box.y + box.h - 140)
  await p.keyboard.press('Escape')
  await p.keyboard.press('Alt+Slash')
  await p.waitForTimeout(500)
  const s9 = await p.evaluate(() => {
    const st = document.querySelector('.amx-drawview .excalidraw .exc-stats')
    if (!st) return null
    const b = st.getBoundingClientRect()
    const board = document.querySelector('.amx-drawview .excalidraw').getBoundingClientRect()
    const head = document.querySelector('.amx-drawhead .lcl-viewhead-actions')?.getBoundingClientRect()
    // 三个点都要点得到它自己:被祖先裁掉 / 被别的层压住时 elementFromPoint 拿到的是别人
    const pts = [[b.left + b.width / 2, b.top + 12], [b.left + 12, b.top + b.height / 2], [b.right - 12, b.bottom - 12]]
    const hits = pts.map(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.exc-stats'))
    return { rect: [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)], hits,
      inBoard: b.left >= board.left - 0.5 && b.right <= board.right + 0.5 && b.top >= board.top - 0.5 && b.bottom <= board.bottom + 0.5,
      belowHead: !head || b.top >= head.bottom }
  })
  check('S9 ⌥/ 统计面板看得见(三点都点得到它)、在白板里、头行下面', !!s9 && s9.hits.every(Boolean) && s9.inBoard && s9.belowHead, JSON.stringify(s9))
  await p.keyboard.press('Alt+Slash')
  await p.close()

  p = await open(browser, '&two', { width: 1700, height: 800 })
  const libLeaf = () => p.evaluate(() => document.querySelector('.amx-boardlib')?.getAttribute('data-board-library') ?? null)
  const canvasOf = async (i) => rectOf(p, `.bsh-main[data-leaf="board-${i}"] .excalidraw`)
  const c0 = await canvasOf(0)
  const c1 = await canvasOf(1)
  await p.mouse.click(c1.x + c1.w / 2, c1.y + c1.h / 2)
  await p.waitForTimeout(300)
  const to1 = await libLeaf()
  await p.mouse.click(c0.x + c0.w / 2, c0.y + c0.h / 2)
  await p.waitForTimeout(300)
  const to0 = await libLeaf()
  check('S7 两块白板:素材库标签跟最近按下的那块(1 → 0 各切一次)', to1 === 'board-1' && to0 === 'board-0', `按 1 后=${to1} 按 0 后=${to0}`)
  await p.close()

  // ── S8 窄 leaf ──
  const narrow = []
  for (const [vw, z] of [[1000, 1], [760, 1.1], [640, 1], [580, 1], [600, 1.1], [520, 1]]) {
    p = await open(browser, '', { width: vw + 300, height: 760 })
    await setZoom(p, z)
    const b = await p.evaluate(({ ISLAND }) => {
      const h = document.querySelector('.amx-drawhead .lcl-viewhead-actions')?.getBoundingClientRect()
      const i = document.querySelector(ISLAND)?.getBoundingClientRect()
      const over = !!h && !!i && h.left < i.right && h.right > i.left && h.top < i.bottom && h.bottom > i.top
      return { head: !!h, island: !!i, over, fit: document.querySelector('.amx-drawhead')?.getAttribute('data-fit') ?? null }
    }, { ISLAND })
    narrow.push({ vw, z, ...b })
    await p.close()
  }
  console.log('  [窄 leaf]', JSON.stringify(narrow))
  check('S8 各宽度下头行都不压住工具岛', narrow.every((n) => !n.over), JSON.stringify(narrow.filter((n) => n.over)))
  check('S8 变窄时真的退化过(收「共享」或挪下去),不是一直宽到能放下', narrow.some((n) => n.fit === 'more' || n.fit === 'below'), JSON.stringify(narrow.map((n) => `${n.vw}@${n.z}:${n.fit}`)))

  await finish(browser)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})

async function finish(browser) {
  await browser.close()
  const bad = results.filter((r) => !r.ok)
  console.log(bad.length ? `\n${bad.length} 项失败` : `\n${results.length}/${results.length} 通过`)
  process.exit(bad.length ? 1 : 0)
}
