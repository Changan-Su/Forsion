// 笔记里的白板卡片(卡片视图方案 A,2026-12-11;docs/ToBeImproved/Xuan白板体验方案_2026-12-11 三节 A)。
//
// 台架:?upage&upane(生产壳镜像 —— `.amx-pane` 是真的滚动容器)+ &udraw(内存画板文件,写回进 __upage.drawWrites)。
// 改前实测(交接笔记):滚轮落在卡上笔记滚 0px、画布被平移;这支把方案 A 的行为钉住:
//   A 预览态滚轮落在卡上 → 笔记滚、画布不动(挡板)
//   B 悬停出「编辑」「在白板中打开」两颗;白板不再挂通用的右上「打开」键;`</>` 还在;第一下点击不露源码行、卡不挪;双击进编辑、焦点进画布
//   C 编辑态滚轮落在卡上 → 笔记不滚、画布平移;Ctrl+滚轮缩放
//   D 编辑中画一个矩形 → Esc(选中时第一下只取消选中)/「完成」/ 点卡外 三条路各退出一次,退出当下就写盘(不等 800ms 防抖);
//     取色器开着时点它、按 Esc 都不退出
//   E 拖底边把手 → md 写成 `|宽x高`,编辑态保持,卡高 = 写进去的高
//   F 只读页(&uro):只有「在白板中打开」,双击不进编辑
//   G 手机宽 + 触屏:卡下有小字、没有「编辑」,点一下 = 打开整页白板(openWikiLink)
// 画布动没动按像素量:静态画布里浅蓝框(#a5d8ff)的包围盒 —— 平移 = 盒子挪、尺寸不变;缩放 = 尺寸变。
//
// 用法:npm run check:boardcard(自带起停 vite;worktree 里设 HARNESS_URL 指自己的端口)
//      --shot=<目录>:另存三态截图(亮 / 暗 / 手机)。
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
const SHOT = (process.argv.find((a) => a.startsWith('--shot=')) || '').slice('--shot='.length)
const results = []
/** 一段断言:中途抛错(改前的代码里找不到按钮之类)记成这一段红,接着跑下一段。 */
async function seg(name, fn) {
  try { await fn() } catch (e) { check(`${name} 段中途出错`, false, String(e.message || e).split('\n')[0]) }
}
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

const NOTE = ['# 周会纪要', '', '这周把流程理了一遍，白板放在下面。', '', '![[Board.excalidraw.md]]', '', '## 待办', '',
  ...Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行占位，让笔记能滚。`)].join('\n\n')
// 混排:行内图片与白板同段(改高整段换文本会删掉图片)、别名带格式(会抹掉 marks)、纯文本对照;三条都是同一块板。
const NOTE_MIXED = ['# 混排', '', '![Photo](photo.png) ![[Board.excalidraw.md]]', '', '![[Board.excalidraw.md|*Diagram*]]', '', '![[Board.excalidraw.md]]', '',
  ...Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行占位。`)].join('\n\n')
const url = (extra = '', note = NOTE) => `${BASE}?upage&upane&udraw${extra}&useed=${encodeURIComponent(note)}`

// 卡片 = `.amx-drawcard`;没有它(改前的代码)就量嵌入画布本身 —— 负对照要能逐条跑红,不在开头就卡死。
// querySelector 按文档序取第一个:卡在它里面那块 .amx-draw 之前。
const CARD = ':is(.amx-drawcard, .unified-embed .amx-draw)'
const cardRect = (p) => p.evaluate((s) => {
  const r = document.querySelector(s)?.getBoundingClientRect()
  return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null
}, CARD)
const paneTop = (p) => p.evaluate(() => Math.round(document.querySelector('.amx-pane').scrollTop))
const setPaneTop = (p, v) => p.evaluate((v) => { document.querySelector('.amx-pane').scrollTop = v }, v)
const editing = (p) => p.evaluate((s) => !!document.querySelector(s)?.hasAttribute('data-editing'), CARD)
const md = (p) => p.evaluate(() => { const w = window.__upage.writes; return w.length ? w[w.length - 1].text : null })
/** 画板文件此刻(最后一次写回后)还在的元素数 + 写回次数 / 最后一次的时刻。 */
const drawState = (p) => p.evaluate(() => {
  const w = window.__upage.drawWrites
  const m = /```json\n([\s\S]*?)\n```/.exec(window.__upage.drawings.get('Board.excalidraw.md') || '')
  const els = m ? JSON.parse(m[1]).elements.filter((e) => !e.isDeleted).length : -1
  return { n: w.length, els, at: w.length ? w[w.length - 1].at : 0 }
})
/** 静态画布里浅蓝框的包围盒(画布 CSS px)。 */
const blueBox = (p) => p.evaluate((s) => {
  const c = document.querySelector(`${s} canvas.excalidraw__canvas.static`) || document.querySelector(`${s} canvas`)
  if (!c) return null
  const ctx = c.getContext('2d')
  const { width: W, height: H } = c
  const d = ctx.getImageData(0, 0, W, H).data
  let x0 = Infinity; let y0 = Infinity; let x1 = -1; let y1 = -1
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const i = (y * W + x) * 4
      if (Math.abs(d[i] - 165) < 14 && Math.abs(d[i + 1] - 216) < 14 && Math.abs(d[i + 2] - 255) < 14) {
        if (x < x0) x0 = x
        if (y < y0) y0 = y
        if (x > x1) x1 = x
        if (y > y1) y1 = y
      }
    }
  }
  const k = W / c.getBoundingClientRect().width
  return x1 < 0 ? null : { x: Math.round(x0 / k), y: Math.round(y0 / k), w: Math.round((x1 - x0) / k), h: Math.round((y1 - y0) / k) }
}, CARD)

async function openPage(browser, extra = '', { note, ...opts } = {}) {
  const p = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1100, height: 800 }, deviceScaleFactor: 1, ...opts })
  p.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  await p.goto(url(extra, note))
  await p.waitForSelector(`${CARD} .excalidraw canvas`, { timeout: 30000, state: 'attached' })
  await p.waitForTimeout(1200)
  return p
}

/** 编辑态里画一个矩形(快捷键,不点工具条 —— 新旧 Xuan 工具岛都能跑)。返回画完的时刻。 */
async function drawRect(p, at) {
  const r = await cardRect(p)
  await p.keyboard.press('r')
  await p.mouse.move(r.x + at[0], r.y + at[1])
  await p.mouse.down()
  await p.mouse.move(r.x + at[0] + 60, r.y + at[1] + 50, { steps: 4 })
  await p.mouse.move(r.x + at[0] + 90, r.y + at[1] + 70, { steps: 4 })
  await p.mouse.up()
  return p.evaluate(() => Date.now())
}

async function shoot(p, name) {
  if (!SHOT) return
  fs.mkdirSync(SHOT, { recursive: true })
  const r = await cardRect(p)
  const vp = p.viewportSize()
  const x = Math.max(0, r.x - 40)
  const y = Math.max(0, r.y - 60)
  const clip = { x, y, width: Math.min(r.w + 80, vp.width - x), height: Math.min(r.h + 140, vp.height - y) }
  await p.screenshot({ path: path.join(SHOT, `${name}.png`), clip })
  await p.screenshot({ path: path.join(SHOT, `${name}-full.png`) })
}

;(async () => {
  const browser = await chromium.launch({ executablePath: findChromium() })
  const renderer = await (async () => {
    const pg = await browser.newPage()
    const n = await pg.goto(BASE.replace(/harness\.html.*$/, 'excalidraw/renderer.js')).then((r) => r.text()).then((t) => (t.match(/data-chrome/g) || []).length).catch(() => -1)
    await pg.close()
    return n
  })()
  console.log(`Xuan renderer 里 data-chrome 出现 ${renderer} 次(0 = 还是 npm 0.1.0,编辑态是整套界面)`)

  const p = await openPage(browser)
  const r0 = await cardRect(p)

  // ── A 预览态滚轮 ──
  await seg('A', async () => {
    const box0 = await blueBox(p)
    await p.mouse.move(r0.x + r0.w / 2, r0.y + r0.h / 2)
    await p.mouse.wheel(0, 300)
    await p.waitForTimeout(400)
    const top = await paneTop(p)
    const box1 = await blueBox(p)
    check('A1 预览态滚轮落在卡上 → 笔记滚动', top > 0, `scrollTop 0 → ${top}`)
    check('A2 预览态画布不动(浅蓝框位置不变)', !!box0 && JSON.stringify(box0) === JSON.stringify(box1), `${JSON.stringify(box0)} → ${JSON.stringify(box1)}`)
    const auto = await p.evaluate((s) => document.querySelector(s).getBoundingClientRect().height, CARD)
    check('A3 缺省高度按内容比例算,落在 [240, 640]', auto >= 240 && auto <= 640, `h=${auto}`)
    await setPaneTop(p, 0)
    await p.waitForTimeout(200)
  })

  // ── B 悬停 / 第一下点击 / 双击 ──
  await seg('B', async () => {
    const r = await cardRect(p)
    await p.mouse.move(r.x + r.w / 2, r.y + r.h / 2)
    await p.waitForTimeout(350)
    const chips = await p.evaluate((s) => [...document.querySelectorAll(`${s} .amx-drawcard-chip`)].map((b) => ({ t: b.textContent.trim(), o: getComputedStyle(b.parentElement).opacity })), CARD)
    check('B1 悬停出两颗:编辑 / 在白板中打开', chips.length === 2 && chips[0].t === '编辑' && chips[1].t === '在白板中打开' && chips.every((c) => c.o === '1'), JSON.stringify(chips))
    const btns = await p.evaluate(() => { const d = document.querySelector('.unified-embed--draw'); return { src: !!d?.querySelector(':scope > .amx-src-btn:not(.amx-open-btn)'), open: !!d?.querySelector(':scope > .amx-open-btn') } })
    check('B2 白板不再挂通用「打开」图标键,`</>` 还在', btns.src && !btns.open, JSON.stringify(btns))
    const overlap = await p.evaluate(() => {
      const a = document.querySelector('.unified-embed--draw > .amx-src-btn').getBoundingClientRect()
      const b = document.querySelector('.amx-drawcard-chips').getBoundingClientRect()
      return { gap: Math.round(a.left - b.right) }
    })
    check('B3 两颗 chip 排在 `</>` 左边、不重叠', overlap.gap >= 2, JSON.stringify(overlap))
    await p.mouse.click(r.x + r.w / 2, r.y + r.h / 2)
    await p.waitForTimeout(400)
    const after1 = await p.evaluate((s) => ({ src: !!document.querySelector('.unified-embed-line-src'), y: Math.round(document.querySelector(s).getBoundingClientRect().y), ed: document.querySelector(s).hasAttribute('data-editing') }), CARD)
    check('B4 第一下点击不露源码行、卡不挪、不进编辑', !after1.src && after1.y === Math.round(r.y) && !after1.ed, `${JSON.stringify(after1)} y0=${Math.round(r.y)}`)
    const boxPreview = await blueBox(p)
    await p.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
    await p.waitForTimeout(700)
    const boxEdit = await blueBox(p)
    // 画面不跳靠 Xuan 的 embed 档(新挂载按内容适配一次)。renderer 还是 npm 0.1.0 时编辑态是整套界面、从 100% 起,这条不断言。
    if (renderer > 0) {
      check('B7 进编辑画面不跳(浅蓝框位置 / 大小差 ≤ 3px)', !!boxPreview && !!boxEdit && ['x', 'y', 'w', 'h'].every((k) => Math.abs(boxPreview[k] - boxEdit[k]) <= 3),
        `${JSON.stringify(boxPreview)} → ${JSON.stringify(boxEdit)}`)
    } else console.log(`SKIP  B7 进编辑画面不跳(renderer 无 embed 档)  | ${JSON.stringify(boxPreview)} → ${JSON.stringify(boxEdit)}`)
    const after2 = await p.evaluate((s) => {
      const c = document.querySelector(s)
      return { ed: c.hasAttribute('data-editing'), src: !!document.querySelector('.unified-embed-line-src'), y: Math.round(c.getBoundingClientRect().y), focus: c.contains(document.activeElement), done: c.querySelector('.amx-drawcard-done')?.textContent }
    }, CARD)
    check('B5 双击进编辑:不露源码、卡不挪、焦点进画布、右上「完成」', after2.ed && !after2.src && after2.y === Math.round(r.y) && after2.focus && after2.done === '完成', JSON.stringify(after2))
    const before = await md(p)
    await p.keyboard.press('r')
    await p.keyboard.press('v')
    await p.waitForTimeout(200)
    check('B6 编辑中按工具键不打进笔记', (await md(p)) === before)
  })

  // ── C 编辑态滚轮 ──
  await seg('C', async () => {
    const r = await cardRect(p)
    await p.mouse.move(r.x + r.w / 2, r.y + r.h / 2 + 40)
    const top0 = await paneTop(p)
    const box0 = await blueBox(p)
    await p.mouse.wheel(0, 120)
    await p.waitForTimeout(400)
    const box1 = await blueBox(p)
    const top1 = await paneTop(p)
    check('C1 编辑态滚轮落在卡上 → 笔记不滚', top1 === top0, `scrollTop ${top0} → ${top1}`)
    check('C2 编辑态滚轮 → 画布平移(框挪了、尺寸没变)', !!box0 && !!box1 && box1.y !== box0.y && Math.abs(box1.w - box0.w) <= 2, `${JSON.stringify(box0)} → ${JSON.stringify(box1)}`)
    await p.keyboard.down('Control')
    await p.mouse.wheel(0, -200)
    await p.keyboard.up('Control')
    await p.waitForTimeout(400)
    const box2 = await blueBox(p)
    check('C3 Ctrl+滚轮 → 画布缩放(框变大)', !!box2 && box2.w > box1.w + 4, `${JSON.stringify(box1)} → ${JSON.stringify(box2)}`)
    check('C4 Ctrl+滚轮也不滚笔记', (await paneTop(p)) === top0)
  })

  // ── D 三条退出路 + 退出即保存 + 取色器 ──
  const exitCase = async (label, how, at) => {
    const s0 = await drawState(p)
    const drawnAt = await drawRect(p, at)
    await p.waitForTimeout(120)
    const exitAt = await how()
    await p.waitForTimeout(300)
    const s1 = await drawState(p)
    const ed = await editing(p)
    const gap = s1.at - exitAt
    check(`${label} → 退出编辑`, !ed)
    check(`${label} → 退出当下写盘(防抖窗 800ms 内,写到了新矩形)`, s1.n > s0.n && s1.els === s0.els + 1 && exitAt - drawnAt < 800 && gap >= 0 && gap < 250,
      `writes ${s0.n}→${s1.n} els ${s0.els}→${s1.els} 画完到退出 ${exitAt - drawnAt}ms 退出到写盘 ${gap}ms`)
  }
  await seg('D', async () => {
    // D1 Esc:画完矩形是选中的 —— 第一下 Esc 只取消选中,第二下才退出
    await exitCase('D1 Esc', async () => {
      await p.keyboard.press('Escape')
      await p.waitForTimeout(150)
      check('D1a 选中元素时第一下 Esc 不退出(让给引擎取消选中)', await editing(p))
      const t = await p.evaluate(() => Date.now())
      await p.keyboard.press('Escape')
      return t
    }, [40, 300])

    // D2 「完成」(从 chip 进编辑)
    const r = await cardRect(p)
    await p.mouse.move(r.x + r.w / 2, r.y + r.h / 2)
    await p.waitForTimeout(300)
    await p.click(`${CARD} .amx-drawcard-chip[data-act="edit"]`, { timeout: 3000 })
    await p.waitForTimeout(600)
    check('D2a 点「编辑」进编辑,焦点进画布', await p.evaluate((s) => { const c = document.querySelector(s); return c.hasAttribute('data-editing') && c.contains(document.activeElement) }, CARD))
    await exitCase('D2 「完成」', async () => {
      const t = await p.evaluate(() => Date.now())
      await p.click(`${CARD} .amx-drawcard-done`, { timeout: 3000 })
      return t
    }, [140, 330])

    // D3 点卡外(先验取色器不退出)
    const r3 = await cardRect(p)
    await p.mouse.dblclick(r3.x + r3.w / 2, r3.y + 30)
    await p.waitForTimeout(600)
    await drawRect(p, [240, 400])
    await p.waitForTimeout(150)
    await p.keyboard.press('s') // 选中元素时 S = 打开描边取色器(引擎快捷键)
    await p.waitForTimeout(400)
    const picker = await p.evaluate(() => {
      const el = document.querySelector('[data-radix-popper-content-wrapper] .color-picker-content, .color-picker-content, [data-radix-popper-content-wrapper]')
      const r = el?.getBoundingClientRect()
      return r && r.width ? { x: r.x + 12, y: r.y + 12, inCard: !!el.closest('.amx-drawcard') } : null
    })
    if (picker) {
      await p.mouse.click(picker.x, picker.y)
      await p.waitForTimeout(250)
      check('D3a 点取色器不退出编辑', await editing(p), JSON.stringify(picker))
      await p.keyboard.press('s')
      await p.waitForTimeout(300)
      await p.keyboard.press('Escape')
      await p.waitForTimeout(250)
      check('D3b 取色器开着时 Esc 只关取色器,不退出', await editing(p))
      // 取色器关掉后焦点可能掉在 body 上:Esc 照样要退得出去(选中着的元素先被取消选中)
      for (let i = 0; i < 3 && (await editing(p)); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(200) }
      check('D3c 取色器关掉后再按 Esc 能退出编辑', !(await editing(p)), `焦点 ${await p.evaluate(() => document.activeElement?.tagName + '.' + String(document.activeElement?.className).slice(0, 30))}`)
      const r4 = await cardRect(p)
      await p.mouse.dblclick(r4.x + r4.w / 2, r4.y + 30)
      await p.waitForTimeout(600)
    } else {
      check('D3a 取色器打开(S 键)', false, '没找到取色器弹层')
    }
    let frozenH = 0
    await exitCase('D3 点卡外', async () => {
      frozenH = Math.round((await cardRect(p)).h)
      const t = await p.evaluate(() => Date.now())
      const para = await p.evaluate(() => {
        const el = [...document.querySelectorAll('.ProseMirror p')].find((x) => x.textContent.includes('第 2 行'))
        // 那段在卡下面,先滚进视口(视口外的坐标点不到它)
        const r0 = el.getBoundingClientRect()
        if (r0.bottom > innerHeight - 40) document.querySelector('.amx-pane').scrollTop += r0.bottom - (innerHeight - 120)
        const r = el.getBoundingClientRect()
        // 按下到 click 这段里,被点的那段正文不许挪(退出时卡高当场放开 = 卡片长高、正文下移,click 落空)
        window.__clickY = {}
        const at = (k) => () => { window.__clickY[k] = Math.round(el.getBoundingClientRect().y) }
        window.addEventListener('pointerdown', at('down'), { capture: true, once: true })
        window.addEventListener('click', at('click'), { capture: true, once: true })
        return { x: r.x + 20, y: r.y + r.height / 2 }
      })
      await p.mouse.click(para.x, para.y)
      return t
    }, [40, 420])
    const cy = await p.evaluate(() => ({ ...window.__clickY, caret: window.getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent?.slice(0, 12) }))
    check('D3d 点卡外退出:按下到 click 之间被点的正文不挪,光标落在被点的那段', cy.down === cy.click && /第 2 行/.test(cy.caret || ''), JSON.stringify(cy))
    // D3e 点卡外退出后冻住的卡高放开,预览随新卡高重新适配:和「进编辑 → Esc」后新挂的预览同一画面
    await p.waitForTimeout(1300)
    const hA = Math.round((await cardRect(p)).h)
    const boxA = await blueBox(p)
    await p.evaluate((s) => { const pane = document.querySelector('.amx-pane'); pane.scrollTop += document.querySelector(s).getBoundingClientRect().top - 60 }, CARD)
    await p.waitForTimeout(250)
    const r5 = await cardRect(p)
    await p.mouse.dblclick(r5.x + r5.w / 2, r5.y + r5.h / 2)
    await p.waitForTimeout(600)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(700)
    const hB = Math.round((await cardRect(p)).h)
    const boxB = await blueBox(p)
    check('D3e 点卡外退出、卡高放开后预览重新适配(与进编辑 → Esc 后的预览差 ≤ 3px)',
      !(await editing(p)) && hA === hB && !!boxA && !!boxB && ['x', 'y', 'w', 'h'].every((k) => Math.abs(boxA[k] - boxB[k]) <= 3),
      `卡高 冻住 ${frozenH} → 放开 ${hA} / Esc 后 ${hB};${JSON.stringify(boxA)} vs ${JSON.stringify(boxB)}`)
  })

  // ── D4 写字中按 Esc:让给引擎(收字),不退出 ──
  await seg('D4', async () => {
    const r = await cardRect(p)
    await p.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
    await p.waitForTimeout(600)
    await p.keyboard.press('t')
    await p.mouse.click(r.x + 60, r.y + r.h - 120)
    await p.waitForTimeout(250)
    await p.keyboard.type('hi')
    const typing = await p.evaluate(() => document.activeElement?.tagName)
    await p.keyboard.press('Escape')
    await p.waitForTimeout(250)
    check('D4 写字中按 Esc 只收字、不退出编辑', typing === 'TEXTAREA' && (await editing(p)), `焦点 ${typing}`)
    for (let i = 0; i < 3 && (await editing(p)); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(200) }
    check('D4b 再按 Esc(取消选中后)退出编辑', !(await editing(p)))
  })

  // ── E 拖底边把手 ──
  await seg('E', async () => {
    // 把卡底边滚进视口(把手在底边;视口外的指针按下 = 点卡外)
    await p.evaluate((s) => { const pane = document.querySelector('.amx-pane'); const b = document.querySelector(s).getBoundingClientRect(); pane.scrollTop += b.bottom - 640 }, CARD)
    await p.waitForTimeout(200)
    const r = await cardRect(p)
    await p.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
    await p.waitForTimeout(600)
    const g = await p.evaluate(() => { const b = document.querySelector('.amx-drawcard-grip').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })
    const h0 = Math.round(r.h)
    await p.mouse.move(g.x, g.y)
    await p.mouse.down()
    await p.mouse.move(g.x, g.y + 40, { steps: 4 })
    await p.mouse.move(g.x, g.y + 80, { steps: 4 })
    const mid = await p.evaluate(() => ({ n: window.__upage.writes.length, h: document.querySelector('.amx-drawcard').style.height }))
    await p.mouse.up()
    // UnifiedPage 防抖落盘(800ms)
    await p.waitForFunction(() => /Board\.excalidraw\.md\|\d+x\d+\]\]/.test(window.__upage.writes.slice(-1)[0]?.text || ''), null, { timeout: 5000 }).catch(() => {})
    const text = await md(p)
    const m = /!\[\[Board\.excalidraw\.md\|(\d+)x(\d+)\]\]/.exec(text || '')
    const after = await p.evaluate((s) => ({ ed: document.querySelector(s).hasAttribute('data-editing'), h: Math.round(document.querySelector(s).getBoundingClientRect().height), w: document.querySelector(s).offsetWidth }), CARD)
    check('E1 拖把手 → md 写成 `|宽x高`(宽 = 卡宽,高 = 原高 + 80)', !!m && Number(m[1]) === after.w && Math.abs(Number(m[2]) - (h0 + 80)) <= 2, `${m ? m[0] : text?.slice(0, 120)} 原高 ${h0} 卡宽 ${after.w}`)
    check('E2 改尺寸后编辑态保持、卡高 = 写进去的高', after.ed && !!m && after.h === Number(m[2]), JSON.stringify(after))
    const sized = await p.evaluate(() => window.__upage.writes.filter((w) => /Board\.excalidraw\.md\|\d+x\d+\]\]/.test(w.text)).length)
    check('E3 拖动中只改 style、不写 md;松手一次写回', mid.n === 0 || !/\|\d+x\d+\]\]/.test(await p.evaluate((i) => window.__upage.writes[i - 1]?.text || '', mid.n)), `拖动中 style.height=${mid.h} 拖动中 writes=${mid.n} 带尺寸的写=${sized}`)
    for (let i = 0; i < 2 && (await editing(p)); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(250) }
    check('E4 拖完把手按 Esc 退出编辑', !(await editing(p)), `焦点 ${await p.evaluate(() => document.activeElement?.tagName + '.' + String(document.activeElement?.className).slice(0, 30))}`)
  })
  await p.close()

  // ── F 只读页 ──
  await seg('F', async () => {
    const q = await openPage(browser, '&uro')
    const r = await cardRect(q)
    await q.mouse.move(r.x + r.w / 2, r.y + r.h / 2)
    await q.waitForTimeout(350)
    const chips = await q.evaluate((s) => [...document.querySelectorAll(`${s} .amx-drawcard-chip`)].map((b) => b.textContent.trim()), CARD)
    await q.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
    await q.waitForTimeout(500)
    check('F1 只读页只有「在白板中打开」,双击不进编辑', chips.length === 1 && chips[0] === '在白板中打开' && !(await editing(q)), JSON.stringify(chips))
    await q.close()
  })

  // ── G 手机宽 + 触屏 ──
  await seg('G', async () => {
    const q = await openPage(browser, '', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
    const coarse = await q.evaluate(() => matchMedia('(pointer: coarse) and (max-width: 820px)').matches)
    check('G0 台架真命中手机判据(粗指针 + 窄屏)', coarse)
    await q.evaluate(() => { window.__opened = []; window.__upage.pageStore.setState({ openWikiLink: (...a) => { window.__opened.push(a[0]) } }) })
    const info = await q.evaluate((s) => ({
      phone: document.querySelector(s)?.hasAttribute('data-phone'),
      cap: document.querySelector('.amx-drawcard-caption')?.textContent.trim(),
      edit: !!document.querySelector(`${s} .amx-drawcard-chip[data-act="edit"]`),
      grip: !!document.querySelector('.amx-drawcard-grip'),
      // 引擎手机布局在查看模式里另挂的「退出查看模式」铅笔钮:卡上看着像「编辑」,必须收掉
      pencil: [...document.querySelectorAll(`${s} .disable-view-mode`)].some((b) => b.getBoundingClientRect().width > 0),
    }), CARD)
    check('G1 手机:卡下小字「Board · 点一下打开」,没有「编辑」(也没有引擎的铅笔钮)', info.phone && info.cap === 'Board · 点一下打开' && !info.edit && !info.pencil, JSON.stringify(info))
    await q.evaluate((s) => document.querySelector(s).scrollIntoView({ block: 'center' }), CARD)
    await q.waitForTimeout(300)
    const r = await cardRect(q)
    // 手指在卡上上滑 = 滚笔记(手机不做原地编辑的理由:滑动必须留给笔记)
    const top0 = await paneTop(q)
    const cdp = await q.context().newCDPSession(q)
    await cdp.send('Input.synthesizeScrollGesture', { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2), yDistance: -200, gestureSourceType: 'touch', speed: 800 })
    await q.waitForTimeout(500)
    const top1 = await paneTop(q)
    check('G3 手指在卡上滑动 → 笔记滚动', top1 > top0 + 50, `scrollTop ${top0} → ${top1}`)
    await setPaneTop(q, top0)
    await q.waitForTimeout(300)
    await q.touchscreen.tap(r.x + r.w / 2, r.y + r.h / 2)
    await q.waitForTimeout(400)
    const opened = await q.evaluate(() => window.__opened)
    check('G2 点一下 = 打开整页白板(openWikiLink 收到白板路径)、不进编辑', opened.length === 1 && opened[0] === 'Board.excalidraw.md' && !(await editing(q)), JSON.stringify(opened))
    await q.close()
  })

  // ── I 改字中直接退出:「完成」/ 点卡外都先让引擎把文字框提交进场景,再卸载(卸载即冲刷)—— 写盘里要有新字 ──
  await seg('I', async () => {
    const q = await openPage(browser)
    const errs = []
    q.on('pageerror', (e) => errs.push(e.message))
    for (const [label, how, word] of [['I1 改字中点「完成」', 'done', 'Alpha42'], ['I2 改字中点卡外', 'outside', 'Beta77']]) {
      await q.evaluate((s) => { const pane = document.querySelector('.amx-pane'); pane.scrollTop += document.querySelector(s).getBoundingClientRect().top - 60 }, CARD)
      await q.waitForTimeout(250)
      const r = await cardRect(q)
      await q.mouse.dblclick(r.x + r.w - 60, r.y + r.h - 60)
      await q.waitForTimeout(700)
      const b = await blueBox(q)
      // 双击浅蓝框 = 给它加一段绑定文字(引擎的文字框)
      await q.mouse.dblclick(r.x + b.x + b.w / 2, r.y + b.y + b.h / 2)
      await q.waitForTimeout(400)
      const ta = await q.evaluate(() => document.activeElement?.matches?.('textarea.excalidraw-wysiwyg') || false)
      await q.keyboard.type(word)
      await q.waitForTimeout(150)
      const n0 = await q.evaluate(() => window.__upage.drawWrites.length)
      if (how === 'done') await q.click('.amx-drawcard-done')
      else await q.mouse.click(r.x + 30, r.y + r.h + 40)
      await q.waitForTimeout(700)
      const st = await q.evaluate((w) => {
        const ws = window.__upage.drawWrites
        return { n: ws.length, written: ws.some((x) => x.source.includes(w)), file: (window.__upage.drawings.get('Board.excalidraw.md') || '').includes(w) }
      }, word)
      check(`${label} → 退出、写盘带新字「${word}」`, ta && !(await editing(q)) && st.n > n0 && st.written && st.file, JSON.stringify({ 文字框有焦点: ta, ...st, n0 }))
    }
    // I3 清空框里的字再点「完成」:要走引擎的提交 —— 空字删掉文字元素、解开框上的绑定(不提交就卸载 = 留下一个空文字元素和悬空绑定)
    {
      const r = await cardRect(q)
      await q.mouse.dblclick(r.x + r.w - 60, r.y + r.h - 60)
      await q.waitForTimeout(700)
      const b = await blueBox(q)
      await q.mouse.dblclick(r.x + b.x + b.w / 2, r.y + b.y + b.h / 2)
      await q.waitForTimeout(400)
      const ta = await q.evaluate(() => document.activeElement?.matches?.('textarea.excalidraw-wysiwyg') || false)
      await q.keyboard.press('Meta+a')
      await q.keyboard.press('Backspace')
      await q.waitForTimeout(150)
      await q.click('.amx-drawcard-done')
      await q.waitForTimeout(700)
      const st = await q.evaluate(() => {
        const m = /```json\n([\s\S]*?)\n```/.exec(window.__upage.drawings.get('Board.excalidraw.md') || '')
        const els = m ? JSON.parse(m[1]).elements : []
        const box = els.find((e) => e.id === 'box-a')
        return { texts: els.filter((e) => e.type === 'text' && !e.isDeleted).map((e) => e.text), boxBound: (box?.boundElements || []).filter((x) => x.type === 'text').length }
      })
      check('I3 清空框里的字再点「完成」→ 引擎提交:文字元素删掉、框上不留绑定', ta && !(await editing(q)) && st.texts.length === 0 && st.boxBound === 0, JSON.stringify({ 文字框有焦点: ta, ...st }))
    }
    check('I4 改字中退出不报页面错误(文字框走完提交、清掉自己的监听)', errs.length === 0, errs.slice(0, 3).join(' | '))
    await q.close()
  })

  // ── J 混排段:行内图片 / 别名带格式的白板段不给把手(改高要整段换文本);纯文本段照旧给,改高不碰同篇别的内容;每次改高单独一步撤销 ──
  await seg('J', async () => {
    const q = await openPage(browser, '', { note: NOTE_MIXED })
    await q.waitForFunction(() => document.querySelectorAll('.amx-drawcard').length >= 2, null, { timeout: 15000 }).catch(() => {})
    const info = await q.evaluate(() => [...document.querySelectorAll('.amx-drawcard')].map((c) => {
      const host = c.closest('.unified-embed-host') || c.closest('p')
      const own = (sel) => [...(host?.querySelectorAll(sel) || [])].some((el) => !el.closest('.unified-embed'))
      return { img: own('img:not(.ProseMirror-separator)'), em: own('em') } // PM 在段尾 widget 后补的 separator 也是 <img>
    }))
    check('J0 行内图片 + 白板同段照样认成白板卡片(这正是整段换文本会删图片的段)', info.some((x) => x.img), JSON.stringify(info))
    const nth = (i) => q.evaluate((i) => { const b = document.querySelectorAll('.amx-drawcard')[i].getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } }, i)
    const anyEditing = () => q.evaluate(() => !!document.querySelector('.amx-drawcard[data-editing]'))
    const grips = []
    for (let i = 0; i < info.length; i++) {
      await q.evaluate((i) => { const c = document.querySelectorAll('.amx-drawcard')[i]; document.querySelector('.amx-pane').scrollTop += c.getBoundingClientRect().top - 60 }, i)
      await q.waitForTimeout(250)
      const r = await nth(i)
      await q.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
      await q.waitForTimeout(600)
      grips.push(await q.evaluate((i) => { const c = document.querySelectorAll('.amx-drawcard')[i]; return { ed: c.hasAttribute('data-editing'), grip: !!c.querySelector('.amx-drawcard-grip') } }, i))
      for (let k = 0; k < 3 && (await anyEditing()); k++) { await q.keyboard.press('Escape'); await q.waitForTimeout(200) }
    }
    check('J1 只有纯文本的白板段给把手;有行内图片 / 别名带格式的段照样能编辑、不给把手',
      info.length > 0 && info.every((x, i) => grips[i]?.ed && grips[i].grip === !(x.img || x.em)), JSON.stringify(grips))
    // 纯文本那张:连拖两次(两次松手间隔远小于 500ms)
    const pi = info.findIndex((x) => !x.img && !x.em)
    if (pi < 0) { check('J2 找到纯文本白板段', false); await q.close(); return }
    await q.evaluate((i) => { const c = document.querySelectorAll('.amx-drawcard')[i]; document.querySelector('.amx-pane').scrollTop += c.getBoundingClientRect().bottom - 560 }, pi)
    await q.waitForTimeout(250)
    const r = await nth(pi)
    await q.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
    await q.waitForTimeout(600)
    const h0 = await q.evaluate((i) => document.querySelectorAll('.amx-drawcard')[i].offsetHeight, pi)
    for (let k = 0; k < 2; k++) {
      const g = await q.evaluate((i) => { const b = document.querySelectorAll('.amx-drawcard')[i].querySelector('.amx-drawcard-grip').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }, pi)
      await q.mouse.move(g.x, g.y)
      await q.mouse.down()
      await q.mouse.move(g.x, g.y + 30, { steps: 2 })
      await q.mouse.move(g.x, g.y + 60, { steps: 2 })
      await q.mouse.up()
      await q.waitForTimeout(60)
    }
    const want2 = new RegExp(`!\\[\\[Board\\.excalidraw\\.md\\|\\d+x${h0 + 120}\\]\\]`)
    await q.waitForFunction((src) => new RegExp(src).test(window.__upage.writes.slice(-1)[0]?.text || ''), want2.source, { timeout: 5000 }).catch(() => {})
    const t2 = await md(q)
    check('J2 纯文本段改高:只写这一条,同篇的行内图片与带格式的别名原样留着',
      want2.test(t2 || '') && /!\[Photo\]\(photo\.png\) !\[\[Board\.excalidraw\.md\]\]/.test(t2 || '') && /!\[\[Board\.excalidraw\.md\|[*_]Diagram[*_]\]\]/.test(t2 || ''),
      (t2 || '').split('\n').filter((l) => l.includes('excalidraw')).join(' ‖ '))
    for (let k = 0; k < 3 && (await anyEditing()); k++) { await q.keyboard.press('Escape'); await q.waitForTimeout(200) }
    // 焦点放回笔记正文,撤销一步 = 只撤第二次改高
    const para = await q.evaluate(() => {
      const p = [...document.querySelectorAll('.ProseMirror p')].find((x) => x.textContent.startsWith('第 ') && x.getBoundingClientRect().top > 40 && x.getBoundingClientRect().bottom < innerHeight - 40)
      const b = p?.getBoundingClientRect()
      return b ? { x: b.x + 30, y: b.y + b.height / 2 } : null
    })
    if (para) await q.mouse.click(para.x, para.y)
    await q.waitForTimeout(150)
    await q.keyboard.press('Meta+z')
    const want1 = new RegExp(`!\\[\\[Board\\.excalidraw\\.md\\|\\d+x${h0 + 60}\\]\\]`)
    await q.waitForFunction((src) => new RegExp(src).test(window.__upage.writes.slice(-1)[0]?.text || ''), want1.source, { timeout: 5000 }).catch(() => {})
    const t1 = await md(q)
    check('J3 两次改高各是一步撤销:撤一步回到第一次的高', !!para && want1.test(t1 || ''), (t1 || '').split('\n').filter((l) => l.includes('excalidraw')).join(' ‖ '))
    await q.close()
  })

  // ── K 平板(触屏、宽于 820,可原地编辑):卡内的笔 / 手指还没抬起时,另一根手指点卡外不退出(不截断这一笔) ──
  await seg('K', async () => {
    const q = await openPage(browser, '', { hasTouch: true })
    const phone = await q.evaluate(() => matchMedia('(pointer: coarse) and (max-width: 820px)').matches)
    await q.evaluate((s) => { const pane = document.querySelector('.amx-pane'); pane.scrollTop += document.querySelector(s).getBoundingClientRect().top - 60 }, CARD)
    await q.waitForTimeout(250)
    const r = await cardRect(q)
    await q.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
    await q.waitForTimeout(700)
    const ed0 = await editing(q)
    await q.keyboard.press('p')
    const cdp = await q.context().newCDPSession(q)
    const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
    const A = (dx) => ({ x: r.x + 200 + dx, y: r.y + 300 + dx / 3, id: 1 })
    const B = { x: r.x + 30, y: r.y + r.h + 40, id: 2 }
    await touch('touchStart', [A(0)])
    for (let i = 1; i <= 4; i++) { await touch('touchMove', [A(i * 15)]); await q.waitForTimeout(16) }
    await touch('touchStart', [A(60), B]) // 第二根手指落在卡外(页边 / 下面的正文)
    await q.waitForTimeout(250)
    const mid = await editing(q)
    await touch('touchEnd', [A(60)])
    for (let i = 5; i <= 8; i++) { await touch('touchMove', [A(i * 15)]); await q.waitForTimeout(16) }
    await touch('touchEnd', [])
    await q.waitForTimeout(300)
    const after = await editing(q)
    check('K1 平板:卡内指针没抬起时,另一根手指点卡外不退出编辑', !phone && ed0 && mid && after, JSON.stringify({ phone, ed0, mid, after }))
    await q.mouse.click(B.x, B.y)
    await q.waitForTimeout(400)
    check('K2 指针都抬起后点卡外照常退出', !(await editing(q)))
    await q.close()
  })

  // ── H 窄卡(非触屏窄窗口)× 英文:编辑态的工具岛与「Done」不许撞 ──
  await seg('H', async () => {
    const q = await openPage(browser, '', { viewport: { width: 560, height: 760 } })
    await q.evaluate(() => window.__upage.setLocale('en'))
    await q.waitForTimeout(300)
    await q.evaluate((s) => { const pane = document.querySelector('.amx-pane'); pane.scrollTop += document.querySelector(s).getBoundingClientRect().top - 120 }, CARD)
    await q.waitForTimeout(300)
    const r = await cardRect(q)
    await q.mouse.move(r.x + r.w / 2, r.y + r.h / 2)
    await q.waitForTimeout(400)
    await shoot(q, 'narrow-en-2-hover')
    await q.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
    await q.waitForTimeout(900)
    await q.mouse.move(r.x + 10, r.y + r.h + 40)
    await q.waitForTimeout(300)
    await shoot(q, 'narrow-en-3-edit')
    const hit = await q.evaluate(() => {
      const a = document.querySelector('.amx-drawcard-done')?.getBoundingClientRect()
      const b = document.querySelector('.amx-drawcard .amx-toolbar, .amx-drawcard .App-toolbar')?.getBoundingClientRect()
      const c = document.querySelector('.amx-drawcard').getBoundingClientRect()
      return a && b ? { overlap: a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom, inside: a.left >= c.left && a.right <= c.right && a.top >= c.top && a.bottom <= c.bottom, done: [Math.round(a.left), Math.round(a.top)], bar: [Math.round(b.left), Math.round(b.right), Math.round(b.bottom)], w: Math.round(c.width) } : null
    })
    check('H1 窄卡(560 宽窗口)× 英文编辑态:「Done」不压工具岛、仍在卡内', !!hit && !hit.overlap && hit.inside, JSON.stringify(hit))
    await q.keyboard.press('Escape')
    await q.waitForTimeout(300)
    check('H2 窄卡 Esc 照样退出', !(await editing(q)))
    await q.close()
  })

  // ── 截图:亮 / 暗 × 静止 / 悬停 / 编辑中;手机静止(--shot) ──
  if (SHOT) {
    for (const [mode, extra] of [['light', ''], ['dark', '&udark']]) {
      const q = await openPage(browser, extra)
      await q.evaluate((s) => { const pane = document.querySelector('.amx-pane'); pane.scrollTop += document.querySelector(s).getBoundingClientRect().top - 120 }, CARD)
      await q.waitForTimeout(400)
      const r = await cardRect(q)
      await q.mouse.move(r.x + r.w + 60, r.y + 20)
      await q.waitForTimeout(300)
      await shoot(q, `${mode}-1-static`)
      await q.mouse.move(r.x + r.w / 2, r.y + r.h / 2)
      await q.waitForTimeout(400)
      await shoot(q, `${mode}-2-hover`)
      await q.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2)
      await q.waitForTimeout(900)
      await q.mouse.move(r.x + r.w + 60, r.y + 20)
      await q.waitForTimeout(400)
      await shoot(q, `${mode}-3-edit`)
      await q.close()
    }
    const q = await openPage(browser, '', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
    await q.evaluate((s) => { const pane = document.querySelector('.amx-pane'); pane.scrollTop += document.querySelector(s).getBoundingClientRect().top - 160 }, CARD)
    await q.waitForTimeout(400)
    await shoot(q, 'phone-1-static')
    await q.close()
  }

  await browser.close()
  const bad = results.filter((r) => !r.ok)
  console.log(`\n${results.length - bad.length}/${results.length} 通过`)
  process.exit(bad.length ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
