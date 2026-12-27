// 笔记本(.notebook.md):真 AmadeusNotebookView + 右栏「页面」,底下是内存里的库(harness ?notebook)。
//   N1 打开停在第 1 页,页码 1 / 3;只有一块画布
//   N2 页码岛翻到下一页:换成那一页自己的画布,旧的拿掉;没动过的页文件一个字节不变
//   N3 写一笔马上翻走:那一笔进它自己那页的文件,没有进下一页
//   N4 翻过来以后键盘接着能翻(焦点跟到新画布)
//   N5 末页加一页:目录多一行,新页的纸和上一页一样,停在新页
//   N6 右栏点一页就翻到那一页;当前页有记号
//   N7 前面插一页 / 复制一页:位置对,复制的内容一样
//   N8 删一页再撤销:顺序和那一页的内容都回来
//   N9 拖动排序
//   N10 整本换纸再撤销:每页各自的纸都回来
//   N11 翻远了的页从内存里放掉
//   N12 坏档那一页:说读不出,前后照样能翻,文件没被改写
//   N13 别的设备删了正看的这一页:停在它原来的位置;加了页:页数跟上
//   N14 没排进来的页:列在最后,放进来以后进目录
//   N15 手机:页码开总览,点一页回到书写;返回键只关总览;选两页删掉
//   N16 读文件慢:翻过去不闪空白(旧画布留到新的画好)
//   N17 跟屏幕的纸、五种纸:新建对话框给的设置写进第一页
//   N18 Desk 磁贴:只读预览,没有页码
//   N19 导出 PDF:一页对一页,大小和纸一样;画出来和整页图对得上;笔迹和纸纹是路径,不是图片
//   N20 只导出选中的几页、不带纸纹;有一页读不出就不导出,说是第几页
//
// 用法:HARNESS_URL=http://localhost:<端口>/harness.html npm run check:notebook(要带翻页的 Xuan,npm 上早于它的版本 N1 起全红)
//   SHOTS=<目录>:顺手拍图。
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
const SHOTS = process.env.SHOTS
const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  | ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`)
}
const PILL = '.amx-book-page:not([data-under]) .amx-pagepill, .amx-book-page:not([data-under]) .amx-book-pill'
const pageName = (i) => `page${String(i).padStart(4, '0')}.excalidraw.md`
const PATH = (file) => `课/生物.notebook.fd/${file}`

async function open(browser, query, options = {}) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1, ...options })
  const page = await context.newPage()
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  await page.goto(`${BASE}?notebook${query}`)
  await page.waitForSelector(PILL, { timeout: 60000 })
  await settled(page)
  return page
}
/** 只剩一块画布,而且露出来了。 */
const settled = (page) => page.waitForFunction(() => {
  const all = document.querySelectorAll('.amx-book-page')
  return all.length === 1 && !all[0].hasAttribute('data-hidden')
}, null, { timeout: 15000 }).then(() => page.waitForTimeout(250))
const at = (page) => page.evaluate(() => window.__notebook.at())
const order = (page) => page.evaluate(() => window.__notebook.order())
const count = (page, file) => page.evaluate((f) => window.__notebook.count(f), file)
const file = (page, name) => page.evaluate((p) => window.__notebook.files.get(p), PATH(name))
const label = (page) => page.locator(PILL).first().innerText().then((s) => /\d+ ?\/ ?\d+/.exec(s.replace(/\s+/g, ' '))?.[0])
const front = (page) => page.evaluate(() => document.querySelector('.amx-book-page:not([data-under])')?.dataset.page)
const next = async (page) => {
  const was = await front(page)
  await page.locator(PILL).first().locator('button').last().click()
  await page.waitForFunction((f) => document.querySelector('.amx-book-page:not([data-under])')?.dataset.page !== f, was, { timeout: 10000 })
  await settled(page)
}
const goTo = async (page, name) => { await page.evaluate((f) => window.__notebook.goTo(f), name); await settled(page) }
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) }
const cell = (page, name) => page.locator(`[data-sel-id="${name}"]`)
const menu = async (page, name, row) => {
  await cell(page, name).hover()
  await cell(page, name).locator('.amx-pg-more').click()
  await page.locator('.ctx-menu button', { hasText: row }).first().click()
  await page.waitForTimeout(350)
}
/** 按「导出」,拿回那份 PDF 和每一页的底细。 */
async function exported(page) {
  const [got] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.locator('[data-pdf=go]').click()])
  const bytes = fs.readFileSync(await got.path())
  const { PDFDocument, PDFName, decodePDFRawStream } = require('pdf-lib')
  const doc = await PDFDocument.load(bytes)
  const pages = doc.getPages().map((p) => {
    const text = Buffer.from(decodePDFRawStream(p.node.Contents()).decode()).toString('latin1')
    const { width: w, height: h } = p.getSize()
    return { w, h, images: (text.match(/ Do$/gm) ?? []).length, curves: (text.match(/ c$/gm) ?? []).length, size: text.length, multiply: String(p.node.Resources().get(PDFName.of('ExtGState')) ?? '') !== '' && /\/Multiply/.test([...doc.context.enumerateIndirectObjects()].filter(([ref]) => String(p.node.Resources().get(PDFName.of('ExtGState'))).includes(String(ref))).map(([, o]) => String(o)).join()) }
  })
  await page.waitForSelector('[data-pdf=go]', { state: 'detached', timeout: 5000 })
  return { bytes, name: got.suggestedFilename(), pages }
}
/** PDF 的这一页和 Xuan 画的整页图比:各自的深色点,在另一张 2 个像素以内(图是 2 倍)找不到的占多少。 */
async function matches(page, bytes, number, name, save) {
  const lib = (f) => fs.readFileSync(require.resolve(`pdfjs-dist/build/${f}`), 'utf8')
  const r = await page.evaluate(async ({ data, number, name, main, worker }) => {
    const url = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))
    const pdfjs = window.__pdfjs ??= await import(/* @vite-ignore */ url(main))
    pdfjs.GlobalWorkerOptions.workerSrc ||= url(worker)
    const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const sheet = await (await pdfjs.getDocument({ data: bin }).promise).getPage(number)
    const view = sheet.getViewport({ scale: 794 * 2 / sheet.getViewport({ scale: 1 }).width })
    const make = () => { const c = document.createElement('canvas'); c.width = 1588; c.height = Math.round(view.height); const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); return [c, g] }
    const [a, ga] = make()
    await sheet.render({ canvasContext: ga, viewport: view }).promise
    const [b, gb] = make()
    const img = new Image()
    img.src = await window.__notebook.picture(name, 1588)
    await img.decode()
    gb.drawImage(img, 0, 0, b.width, b.height)
    const dark = (g) => { const d = g.getImageData(0, 0, a.width, a.height).data; const o = new Uint8Array(a.width * a.height); for (let i = 0; i < o.length; i++) o[i] = d[4 * i] + d[4 * i + 1] + d[4 * i + 2] < 480 ? 1 : 0; return o }
    const [da, db] = [dark(ga), dark(gb)]
    const lost = (x, y) => { let n = 0, all = 0; const w = a.width; for (let i = 2 * w + 2; i < x.length - 2 * w - 2; i++) if (x[i]) { all++; let hit = false; for (let dy = -2; dy <= 2 && !hit; dy++) for (let dx = -2; dx <= 2 && !hit; dx++) hit = !!y[i + dy * w + dx]; if (!hit) n++ } return [n / Math.max(1, all), all] }
    const [missing, all] = lost(db, da)
    return { missing, extra: lost(da, db)[0], dark: all, a: a.toDataURL('image/png'), b: b.toDataURL('image/png') }
  }, { data: bytes.toString('base64'), number, name, main: lib('pdf.min.mjs'), worker: lib('pdf.worker.min.mjs') })
  if (save) for (const k of ['a', 'b']) fs.writeFileSync(`${save}-${k === 'a' ? 'pdf' : 'image'}.png`, Buffer.from(r[k].split(',')[1], 'base64'))
  return { missing: +r.missing.toFixed(4), extra: +r.extra.toFixed(4), dark: r.dark }
}
/** 拿画笔画一笔。 */
async function draw(page, x, y) {
  await page.keyboard.press('Escape')
  await page.locator('.amx-book-page:not([data-under]) .excalidraw').first().focus()
  await page.keyboard.press('p')
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + i * 14, y + (i % 2) * 12)
  await page.mouse.up()
}

const scenarios = {
  async turning(browser) {
    const page = await open(browser, '&pages=3')
    check('N1 打开停在第 1 页', await label(page) === '1 / 3' && await front(page) === pageName(1), await label(page))
    // 引擎第一次打开别处写的白板会补齐缺的字段,存一次;打开过一遍再比
    for (const i of [2, 3, 1]) { await goTo(page, pageName(i)); await page.waitForTimeout(1100) }
    const before = await Promise.all([1, 2, 3].map((i) => file(page, pageName(i))))
    await next(page)
    check('N2 翻到第 2 页,换成那一页的画布', await front(page) === pageName(2) && await label(page) === '2 / 3', await label(page))
    await next(page)
    await page.waitForTimeout(1200)
    const after = await Promise.all([1, 2, 3].map((i) => file(page, pageName(i))))
    check('N2 没动过的页文件一个字节不变', before.every((t, i) => t === after[i]), before.map((t, i) => t === after[i]))
    await goTo(page, pageName(2))
    const had = [await count(page, pageName(2)), await count(page, pageName(3))]
    await draw(page, 520, 420)
    await next(page)
    await page.waitForTimeout(1500)
    check('N3 写一笔马上翻走,那一笔在它自己那页', await count(page, pageName(2)) === had[0] + 1 && await count(page, pageName(3)) === had[1], { p2: await count(page, pageName(2)), p3: await count(page, pageName(3)), had })
    await page.keyboard.press('PageUp')
    await page.waitForTimeout(400)
    await settled(page)
    check('N4 翻过来以后键盘接着翻', await front(page) === pageName(2), await front(page))
    await goTo(page, pageName(3))
    await next(page)
    await page.waitForTimeout(400)
    const now = await order(page)
    const text = await file(page, now[3] ?? '')
    check('N5 末页加一页,停在新页', now.length === 4 && await at(page) === now[3] && await label(page) === '4 / 4', { n: now.length, label: await label(page) })
    check('N5 新页的纸和上一页一样(点阵)', /forsion-paper-pattern: dots/.test(text ?? '') && /forsion-paper: A4/.test(text ?? ''), (text ?? '').slice(0, 160))
    await page.context().close()
  },
  async overview(browser) {
    const page = await open(browser, '&pages=5&side')
    await page.waitForFunction(() => document.querySelectorAll('.nb-side .amx-pg-paper img').length === 5, null, { timeout: 30000 })
    await shot(page, 'desk')
    await cell(page, pageName(3)).locator('.amx-pg-open').click()
    await settled(page)
    check('N6 点一页就翻过去,当前页有记号', await front(page) === pageName(3) && await page.locator('[data-current]').getAttribute('data-sel-id') === pageName(3), await front(page))
    await menu(page, pageName(2), '在前面插一页')
    await settled(page)
    let now = await order(page)
    const fresh = now[1]
    check('N7 在第 2 页前面插一页', now.length === 6 && now[0] === pageName(1) && now[2] === pageName(2) && await front(page) === fresh, now)
    await menu(page, pageName(4), '复制这一页')
    await settled(page)
    now = await order(page)
    const copy = now[now.indexOf(pageName(4)) + 1]
    check('N7 复制的在它后面,内容一样', now.length === 7 && await file(page, copy) === await file(page, pageName(4)), now)

    const was = await order(page)
    const text = await file(page, pageName(2))
    await menu(page, pageName(2), '删除这一页')
    const gone = await order(page)
    check('N8 删掉一页', !gone.includes(pageName(2)) && await file(page, pageName(2)) === undefined, gone)
    await shot(page, 'desk-undo')
    await page.locator('button', { hasText: '撤销' }).first().click()
    await page.waitForTimeout(500)
    check('N8 撤销后顺序和内容都回来', JSON.stringify(await order(page)) === JSON.stringify(was) && await file(page, pageName(2)) === text, await order(page))

    const [from, to] = [await cell(page, pageName(1)).boundingBox(), await cell(page, pageName(2)).boundingBox()]
    await page.mouse.move(from.x + 40, from.y + 40)
    await page.mouse.down()
    await page.mouse.move(from.x + 60, from.y + 60, { steps: 4 })
    await page.mouse.move(to.x + 40, to.y + 44, { steps: 12 })
    await page.waitForTimeout(250)
    await shot(page, 'desk-drag')
    await page.mouse.up()
    await page.waitForTimeout(500)
    now = await order(page)
    check('N9 拖到第 3 页后面', now[2] === pageName(1) && now.length === was.length, now)

    const papers = () => page.evaluate(() => [...window.__notebook.files].filter(([p]) => /excalidraw/.test(p)).map(([p, t]) => [p, /forsion-paper-pattern: (\w+)/.exec(t)?.[1] ?? '', /forsion-grid-h: (\d+)/.exec(t)?.[1] ?? '', /forsion-grid-v: (\d+)/.exec(t)?.[1] ?? '']))
    const old = JSON.stringify(await papers())
    await cell(page, pageName(3)).hover()
    await cell(page, pageName(3)).locator('.amx-pg-more').click()
    await page.locator('.ctx-menu button', { hasText: '换整本的纸' }).first().click()
    await page.locator('button[role^="menuitem"]', { hasText: '康奈尔' }).first().click()
    await page.waitForTimeout(1500)
    const changed = await papers()
    check('N10 整本换成康奈尔', changed.every(([, p]) => p === 'cornell'), changed.map((x) => x[1]))
    await page.locator('button', { hasText: '撤销' }).last().click()
    await page.waitForTimeout(1500)
    check('N10 撤销后每页换回自己的纸', JSON.stringify(await papers()) === old, (await papers()).map((x) => x.slice(1)))
    await page.context().close()
  },
  async memory(browser) {
    const page = await open(browser, '&pages=12')
    for (const i of [2, 5, 9, 12]) await goTo(page, pageName(i))
    await page.waitForTimeout(3600)
    const loaded = await page.evaluate(() => window.__notebook.loaded())
    check('N11 翻远了的页不留在内存里', loaded.length <= 3, loaded)
    await page.context().close()
  },
  async broken(browser) {
    const page = await open(browser, '&pages=3&bad=1')
    const text = await file(page, pageName(2))
    await next(page)
    check('N12 坏档那页说读不出,页码还在', /读不出/.test(await page.locator('.amx-book').innerText()) && await label(page) === '2 / 3', await label(page))
    await shot(page, 'broken')
    await next(page)
    check('N12 能翻过它', await front(page) === pageName(3), await front(page))
    await page.waitForTimeout(1200)
    check('N12 坏档没被改写', await file(page, pageName(2)) === text)
    await page.context().close()
  },
  async elsewhere(browser) {
    const page = await open(browser, '&pages=4&loose&side')
    await goTo(page, pageName(2))
    await page.evaluate(([book, line]) => window.__notebook.external(book, window.__notebook.files.get(book).replace(line, '')), ['课/生物.notebook.md', `![[${pageName(2)}]]\n`])
    await page.waitForTimeout(300)
    await settled(page)
    check('N13 正看的页被别处删了:停在原来的位置', await front(page) === pageName(3) && await label(page) === '2 / 3', { front: await front(page), label: await label(page) })
    const loose = page.locator('.amx-pages-loose .amx-pg-open')
    check('N14 没排进来的页列在最后', await loose.count() === 2, await loose.count())
    await loose.last().scrollIntoViewIfNeeded()
    await shot(page, 'loose')
    await loose.last().click()
    await page.locator('.ctx-menu button', { hasText: '放到最后' }).click()
    await page.waitForTimeout(500)
    await settled(page)
    const now = await order(page)
    check('N14 放进来以后进了目录', now.at(-1) === 'zz000000.excalidraw.md' && await front(page) === now.at(-1), now)
    await page.context().close()
  },
  async phone(browser) {
    const page = await open(browser, '&pages=6&phone', { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
    await shot(page, 'phone')
    const over = page.locator('.amx-pages[data-layout="full"]')
    const show = async () => { await page.locator('.amx-pagepill-n').first().tap(); await over.waitFor() }
    await show()
    await page.waitForTimeout(1800)
    await shot(page, 'phone-overview')
    const back = await page.evaluate(() => {
      const probe = !window.dispatchEvent(new CustomEvent('forsion:mobile-back', { cancelable: true, detail: { probe: true } }))
      const still = !!document.querySelector('.amx-pages')
      window.dispatchEvent(new Event('forsion:mobile-back', { cancelable: true }))
      return { probe, still }
    })
    await page.waitForTimeout(200)
    check('N15 返回键只关总览', back.probe && back.still && await over.count() === 0, back)
    await show()
    await cell(page, pageName(4)).locator('.amx-pg-open').tap()
    await settled(page)
    check('N15 点一页回到书写', await over.count() === 0 && await front(page) === pageName(4), await front(page))
    await show()
    await page.locator('.amx-pages-text', { hasText: '选择' }).tap()
    for (const i of [1, 2]) await cell(page, pageName(i)).locator('.amx-pg-open').tap()
    await shot(page, 'phone-select')
    await page.locator('.amx-pages-head button[aria-label^="删除"]').tap()
    await page.waitForTimeout(500)
    const now = await order(page)
    check('N15 选两页删掉', now.length === 4 && now[0] === pageName(3), now)
    await page.context().close()
  },
  async slow(browser) {
    const page = await open(browser, '&pages=8&slow=450')
    // 跳到没预先读好的一页:每一帧都得有一块露着的画布
    const blank = page.evaluate(async () => {
      let seen = 0
      const end = performance.now() + 1600
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame)
        if (!document.querySelector('.amx-book-page:not([data-hidden]) .excalidraw canvas')) seen++
      }
      return seen
    })
    await page.evaluate((f) => window.__notebook.goTo(f), pageName(6))
    check('N16 慢的时候旧画布留到新的画好', await blank === 0, `空白 ${await blank} 帧`)
    await settled(page)
    check('N16 翻到了', await front(page) === pageName(6), await front(page))
    await page.context().close()
  },
  async tile(browser) {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 420, height: 520 } })
    const page = await context.newPage()
    await page.goto(`${BASE}?notebook&tile&pages=2`)
    await page.waitForSelector('.amx-drawpreview-open', { timeout: 60000 })
    await page.waitForSelector('.excalidraw canvas')
    await page.waitForTimeout(1200)
    const before = await file(page, pageName(1))
    await page.mouse.move(120, 200)
    await page.mouse.down()
    await page.mouse.move(260, 260, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(1200)
    await shot(page, 'tile')
    check('N18 Desk 磁贴只看不写', await page.locator('.amx-pagepill, .amx-book-pill').count() === 0 && await file(page, pageName(1)) === before)
    await context.close()
  },
  async pdf(browser) {
    const page = await open(browser, '&pages=5&rich&side', { acceptDownloads: true })
    await page.locator('[data-pages-pdf]').click()
    await page.waitForSelector('[data-pdf=go]')
    await shot(page, 'pdf-dialog')
    const whole = await exported(page)
    check('N19 一页对一页,A4 大小', whole.pages.length === 5 && whole.pages.every((p) => Math.abs(p.w - 595.28) < 0.6 && Math.abs(p.h - 841.89) < 0.6), whole.pages.map((p) => [p.w.toFixed(1), p.h.toFixed(1)].join('x')))
    check('N19 文件名是本子的名字', whole.name === '生物.pdf', whole.name)
    // 第 1 页:两张图、三行字(箭头上一行、正文两行)、框的名字;第 2 页:裁过的图、框的名字;别的页一张图片都没有
    check('N19 笔迹和纸纹是路径,只有图片和文字是位图', whole.pages[0].images === 6 && whole.pages[1].images === 3 && whole.pages.slice(2).every((p) => p.images === 0) && whole.pages.every((p) => p.curves > 300), whole.pages.map((p) => ({ images: p.images, curves: p.curves })))
    for (let i = 0; i < 5; i++) {
      const same = await matches(page, whole.bytes, i + 1, pageName(i + 1), SHOTS && path.join(SHOTS, `pdf-${i + 1}`))
      check(`N19 第 ${i + 1} 页画出来和整页图一样`, same.missing < 0.03 && same.extra < 0.03 && same.dark > 5000, same)
    }

    await cell(page, pageName(2)).locator('.amx-pg-open').click({ modifiers: ['Alt'] })
    await cell(page, pageName(4)).locator('.amx-pg-open').click({ modifiers: ['Alt'] })
    await page.locator('[data-pages-pdf]').click()
    await page.locator('[data-pdf=nolines]').click()
    const picked = await page.locator('[data-pdf=some]').getAttribute('aria-checked')
    const some = await exported(page)
    check('N20 选了两页就缺省只导出这两页', picked === 'true' && some.pages.length === 2, { picked, n: some.pages.length })
    check('N20 不带纸纹', some.pages.every((p, i) => p.curves > 300 && p.size < whole.pages[[1, 3][i]].size && !p.multiply) && whole.pages[1].multiply, some.pages)
    await page.context().close()

    const bad = await open(browser, '&pages=3&bad=1&side', { acceptDownloads: true })
    let downloads = 0
    bad.on('download', () => downloads++)
    await bad.locator('[data-pages-pdf]').click()
    await bad.locator('[data-pdf=go]').click()
    const said = bad.locator('dialog [data-pdf=error]')
    await said.waitFor({ timeout: 10000 }).catch(() => {})
    check('N20 有一页读不出:不导出,在对话框里说是第几页', !downloads && await said.innerText().catch(() => '') === '第 2 页读不出，没有导出。', { downloads })
    await bad.evaluate(() => window.dispatchEvent(new Event('forsion:mobile-back', { cancelable: true })))
    check('N20 手机的返回键关掉对话框', await bad.locator('dialog').count() === 0 || await bad.waitForSelector('dialog', { state: 'detached', timeout: 3000 }).then(() => true, () => false))
    await bad.context().close()
  },
  async create(browser) {
    const page = await open(browser, '&pages=1')
    const made = page.evaluate(() => window.__notebook.create())
    await page.waitForSelector('.amx-paperpick')
    await page.locator('.amx-paperpick-one', { hasText: '点阵' }).click()
    await shot(page, 'dialog')
    await page.locator('.amx-bs-chip', { hasText: '跟屏幕' }).click()
    await page.locator('.dialog-input').fill('物理')
    await page.locator('.dialog-btn[data-primary]').click()
    const result = await made
    const text = await page.evaluate(() => [...window.__notebook.files].find(([p]) => p.startsWith('物理.notebook.fd/'))?.[1])
    check('N17 新建:目录和第一页都写下了', result === '物理.notebook.md' && /forsion-paper: 1280x768/.test(text ?? '') && /forsion-paper-pattern: dots/.test(text ?? ''), { result, head: (text ?? '').slice(0, 200) })
    await page.context().close()
  },
}

;(async () => {
  const only = process.argv.slice(2)
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  for (const [name, run] of Object.entries(scenarios)) {
    if (only.length && !only.includes(name)) continue
    try { await run(browser) } catch (e) { check(`${name} 没跑完`, false, String(e.message).split('\n')[0]) }
  }
  await browser.close()
  const bad = results.filter((r) => !r.ok)
  console.log(`\n${results.length - bad.length}/${results.length} 通过`)
  process.exit(bad.length ? 1 : 0)
})()
