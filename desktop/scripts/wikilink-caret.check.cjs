// 带双链的那一行:光标进到行尾后面的空白里,落在行尾,不是行首 / 链接里面(2026-12-04 用户报)。
// 真 Chromium × 生产 UnifiedPage 台架(harness.html?upage)。覆盖单击、拖选和键盘:
//   · 鼠标点在行尾后面的空白(紧贴、往右、正文右缘);
//   · 从渲染双链末尾向上、向下跨段拖选，核对起点、选中文字和原生选区；
//   · 方向键从上一行 / 下一行走进来(目标列在这一行的行尾右边)。
// 双链渲染后源码被藏起来(display:none),浏览器原生的光标落点会掉进藏起的 `[[` 后面 —— 用户看到的就是「跑到最前面」,
// 而且链接当场露出源码。行的形态逐一列开:只有一条链接、链接收尾、链接在中间、未建的链接、带别名、列表、任务、引用、标题。
// 用法:npm run check:wikicaret(自带起停 vite);或已起 vite 后 HARNESS_URL=… node scripts/wikilink-caret.check.cjs
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('playwright-core')

function findChromium() {
  if (process.env.CHROMIUM_EXE) return process.env.CHROMIUM_EXE
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  for (const d of fs.readdirSync(root).filter((x) => x.startsWith('chromium-')).sort().reverse())
    for (const app of ['Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(root, d, 'chrome-mac-arm64', app)
      if (fs.existsSync(p)) return p
    }
  throw new Error('找不到 chromium,设 CHROMIUM_EXE 环境变量')
}

const BASE = process.env.HARNESS_URL || 'http://localhost:5173/harness.html'
const PM = '.unified-body .ProseMirror'
const results = []
function check(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

// 每一行前后各夹一行更长的普通文字:方向键从它们的行尾走进来时,目标列一定在这一行的行尾右边。
const LONG = '这一行普通文字故意写得比较长一些,好让方向键的目标列落在下一行的行尾右边'
const SHAPES = [
  { key: 'only', md: '[[乙笔记]]', end: '乙笔记' },
  { key: 'tail', md: '另见 [[乙笔记]]', end: '乙笔记' },
  { key: 'mid', md: '参见 [[乙笔记]] 的说明', end: '的说明' },
  { key: 'ghost', md: '[[Forsion]]', end: 'Forsion' },
  { key: 'alias', md: '另见 [[乙笔记|别名]]', end: '别名' },
  { key: 'highlight', md: '另见 <mark>[[乙笔记|高亮]]</mark>', end: '高亮' },
  { key: 'two', md: '[[甲笔记]] [[乙笔记]]', end: '乙笔记' },
  { key: 'list', md: '- 列表项 [[乙笔记]]', end: '乙笔记' },
  { key: 'task', md: '- [ ] 任务 [[乙笔记]]', end: '乙笔记' },
  { key: 'quote', md: '> 引用 [[乙笔记]]', end: '乙笔记' },
  { key: 'heading', md: '## 标题 [[乙笔记]]', end: '乙笔记' },
]
// 一段占好几行:只查 ⌘← / Home / ⌘→ 停在光标那一行。`plain` 没有双链,是对照:原生就该是对的。
const ROWS = [
  { key: 'wrap', md: '折行段落'.repeat(40) + ' [[乙笔记]]', end: '乙笔记', rows: true },
  { key: 'wrapmid', md: '折行段落'.repeat(40) + ' [[乙笔记]] 的说明', end: '的说明', rows: true },
  { key: 'break', md: '第一行\\\n第二行 [[甲笔记]]\\\n第三行 [[乙笔记]]', end: '乙笔记', rows: true },
  { key: 'breakonly', md: '第一行\\\n[[甲笔记]]\\\n[[乙笔记]]', end: '乙笔记', rows: true },
  { key: 'plain', md: '折行段落'.repeat(40) + ' 乙笔记', end: '乙笔记', rows: true, at: '乙笔记' },
]
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null

/** 光标所在的那一行:光标后面还剩什么(藏起的源码不算可见字)、光标在不在链接源码里。 */
const caretInfo = (page) => page.evaluate(() => {
  const v = window.__upage.probe.view()
  const { head, empty } = v.state.selection
  const $h = v.state.doc.resolve(head)
  const block = $h.parent
  const text = block.textContent
  const off = head - $h.start()
  const before = text.slice(0, off), after = text.slice(off)
  // 光标是否落在一条 [[…]] 的里面(两端之间)
  let inside = false
  const re = /\[\[[^\]]*\]\]/g
  let m
  while ((m = re.exec(text))) if (off > m.index && off < m.index + m[0].length) inside = true
  return { empty, text, before, after, inside, revealed: !!document.querySelector(`${'.unified-body .ProseMirror'} .wikilink-src`) }
})

async function main() {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const zooms = (process.env.ZOOMS || '1,1.1').split(',').map(Number)
  for (const shape of [...SHAPES, ...ROWS]) {
    if (ONLY && !ONLY.includes(shape.key)) continue
    const md = `# 测试\n\n${LONG}\n\n${shape.md}\n\n${LONG}\n`
    for (const zoom of zooms) {
      const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1100, height: 800 }, deviceScaleFactor: 2 })
      page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
      await page.goto(`${BASE}?upage&useed=${encodeURIComponent(md)}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
      await page.waitForSelector(PM, { timeout: 120000 })
      await page.evaluate(() => window.__pageStore.setState({ pages: ['甲笔记.md', '乙笔记.md'], files: [] }))
      if (zoom !== 1) await page.evaluate((z) => { document.querySelector('.unified-body').closest('.upage-host, .unified-page, body').style.zoom = String(z) }, zoom)
      await page.waitForTimeout(500)
      // 目标行:顶层第 3 个块(标题、长行之后)
      const geom = () => page.evaluate((pm) => {
        const root = document.querySelector(pm)
        const blocks = [...root.children]
        const g = (el) => {
          const range = document.createRange(); range.selectNodeContents(el)
          const rects = [...range.getClientRects()].filter((x) => x.width > 0 && x.height > 0)
          const last = rects.reduce((a, b) => (b.bottom > a.bottom + 1 || (Math.abs(b.bottom - a.bottom) <= 1 && b.right > a.right) ? b : a), rects[0])
          return { right: last.right, y: last.top + last.height / 2 }
        }
        const pr = root.getBoundingClientRect()
        return { target: g(blocks[2]), above: g(blocks[1]), below: g(blocks[3]), pmRight: pr.right }
      }, PM)
      const tag = `${shape.key}@${zoom}`
      const atEnd = (c) => c.empty && !c.inside && c.after.trim() === '' && c.text.trim().length > 0
      // 先点到上面的长行,再点目标行行尾后面
      const reset = async () => { const g = await geom(); await page.mouse.click(g.above.right - 2, g.above.y); await page.waitForTimeout(150) }
      // 光标紧跟在最后一条双链后面,按 ⌘← / Home / ⇧⌘←:停在这一视觉行的行首,不跳到这一段前面的行;⌘→ 再回到行尾。
      const lineKeys = async (keys) => {
        await page.evaluate((plain) => {
          const v = window.__upage.probe.view()
          let at = -1
          v.state.doc.descendants((n, pos) => {
            if (!n.isTextblock || !n.textContent.includes(plain || '[[')) return
            // 段内换行也占一个位置,不能拿 textContent 的下标当位置
            const t = n.textBetween(0, n.content.size, '\n', '\n')
            at = pos + 1 + (plain ? t.lastIndexOf(plain) + plain.length : /<\/mark>$/.test(t) ? t.length : t.lastIndexOf(']]') + 2)
          })
          v.focus()
          v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, at)))
          window.__caretFrom = at
        }, shape.at)
        await page.waitForTimeout(120)
        for (const k of keys) { await page.keyboard.press(k); await page.waitForTimeout(150) }
        return page.evaluate(() => {
          const v = window.__upage.probe.view(), { $anchor, $head } = v.state.selection
          const from = window.__caretFrom, $from = v.state.doc.resolve(from)
          const block = v.nodeDOM($from.before())
          const range = document.createRange(); range.selectNodeContents(block)
          const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
          const last = Math.max(...rects.map((r) => r.bottom))
          // 落在链接前缘时 PM 的坐标取自藏起的源码(全 0),改量那条链接本身
          let c = v.coordsAtPos($head.pos, 1)
          if (!c.bottom) c = [...block.querySelectorAll('.wikilink')].pop().getBoundingClientRect()
          return { head: $head.pos, anchor: $anchor.pos, from, start: $from.start(), end: $from.end(),
            lastRow: Math.abs(c.bottom - last) < 10, x: Math.round(c.left - block.getBoundingClientRect().left) }
        })
      }
      for (const keyName of ['Meta+ArrowLeft', 'Home', 'Shift+Meta+ArrowLeft']) {
        const r = await lineKeys([keyName])
        const atStart = shape.rows ? r.head > r.start && r.head < r.from && r.lastRow && Math.abs(r.x) < 6 : r.head === r.start
        check(`${tag} 双链后按 ${keyName} 到本行行首`, atStart && r.anchor === (keyName.startsWith('Shift') ? r.from : r.head), JSON.stringify(r))
      }
      {
        const r = await lineKeys(['Meta+ArrowLeft', 'Meta+ArrowRight'])
        check(`${tag} ⌘← 后按 ⌘→ 回到行尾`, r.head === r.end && r.anchor === r.end, JSON.stringify(r))
      }
      if (shape.key === 'break') {
        // 刚跨到下一行就按 ⌘←,中间不停:按新的一行算,不按上一行
        await page.evaluate(() => {
          const v = window.__upage.probe.view()
          let at = -1
          v.state.doc.descendants((n, pos) => { if (n.isTextblock && n.textContent.startsWith('第一行')) at = pos + 1 + '第一行'.length })
          v.focus()
          v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, at)))
        })
        await page.waitForTimeout(150)
        await page.evaluate(() => { const s = getSelection(); s.modify('move', 'forward', 'character'); s.modify('move', 'forward', 'character') })
        await page.keyboard.press('Meta+ArrowLeft')
        await page.waitForTimeout(200)
        const offset = await page.evaluate(() => window.__upage.probe.view().state.selection.$head.parentOffset)
        check(`${tag} 刚换行就按 ⌘←:到新一行的行首`, offset === '第一行'.length + 1, String(offset))
        // 已经选中第二行的「二行」再按:⇧⌘← 保留选中的字、往前补到行首;⌘← 收到这一行行首
        const row = '第一行'.length + 1
        for (const [keyName, want] of [['Shift+Meta+ArrowLeft', [row, row + 3]], ['Meta+ArrowLeft', [row, row]]]) {
          await page.evaluate((row) => {
            const v = window.__upage.probe.view()
            let start = -1
            v.state.doc.descendants((n, pos) => { if (n.isTextblock && n.textContent.startsWith('第一行')) start = pos + 1 })
            v.focus()
            v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, start + row + 1, start + row + 3)))
          }, row)
          await page.waitForTimeout(150)
          await page.keyboard.press(keyName)
          await page.waitForTimeout(200)
          const got = await page.evaluate(() => { const { $from, $to } = window.__upage.probe.view().state.selection; return [$from.parentOffset, $to.parentOffset] })
          check(`${tag} 选中几个字再按 ${keyName}`, got.join() === want.join(), `${got} 应为 ${want}`)
        }
      }
      if (shape.rows) { await page.close(); continue }
      let g = await geom()
      for (const [label, dx] of [['紧贴行尾', 10], ['往右', 160], ['正文右缘', null]]) {
        await reset()
        g = await geom()
        const x = dx === null ? g.pmRight - 3 : Math.min(g.pmRight - 3, g.target.right + dx)
        // 给浏览器时间在松手前更新原生选区，瞬时点击会掩盖双链提前露源码的问题。
        await page.mouse.click(x, g.target.y, { delay: dx === 160 ? 100 : 0 })
        await page.waitForTimeout(250)
        const c = await caretInfo(page)
        check(`${tag} 点行尾后面(${label})`, atEnd(c), JSON.stringify(c))
      }
      if (shape.key === 'only') {
        // 字形上下的行内留白也属于这一行。只测字形中线会漏掉点到 [[ 前面的回归。
        for (const side of ['top', 'bottom']) {
          await reset()
          const row = await page.locator(PM + ' > :nth-child(3)').boundingBox()
          await page.mouse.click(row.x + row.width - 20, row.y + (side === 'top' ? 2 : row.height - 2), { delay: 100 })
          await page.waitForTimeout(250)
          const c = await caretInfo(page)
          check(`${tag} 行内留白 ${side}`, c.empty && c.before === shape.md && !c.after && !c.revealed, JSON.stringify(c))
        }
      }
      for (const [from, keyName] of [['above', 'ArrowDown'], ['below', 'ArrowUp']]) {
        g = await geom()
        await page.mouse.click(g[from].right - 2, g[from].y)
        await page.keyboard.press('End')
        await page.waitForTimeout(150)
        await page.keyboard.press(keyName)
        await page.waitForTimeout(250)
        const c = await caretInfo(page)
        check(`${tag} 从${from === 'above' ? '上一行' : '下一行'}行尾按 ${keyName} 走进来`, atEnd(c), JSON.stringify(c))
      }
      // ←/→ 从行尾往左一格:照旧走进链接里、露出源码(这是编辑链接的入口,别被上面的修正吃掉)
      if (/\]\](?:<\/mark>)?$/.test(shape.md.trimEnd())) {
        await reset()
        g = await geom()
        await page.mouse.click(g.target.right + 10, g.target.y)
        await page.waitForTimeout(150)
        await page.keyboard.press('ArrowLeft')
        await page.waitForTimeout(250)
        const c = await caretInfo(page)
        check(`${tag} 行尾按 ← 一格:走进链接、露出源码(编辑入口不变)`, c.inside && c.revealed, JSON.stringify(c))
      }
      if (shape.key === 'only' || shape.key === 'alias') {
        for (const direction of ['above', 'below']) {
          await reset()
          g = await geom()
          const row = await page.locator(PM + ' > :nth-child(3)').boundingBox()
          await page.mouse.move(row.x + row.width - 30, row.y + 2)
          await page.mouse.down()
          await page.waitForTimeout(120)
          await page.mouse.move(g[direction].right - 70, g[direction].y, { steps: 12 })
          await page.mouse.up()
          await page.waitForTimeout(200)
          const drag = await page.evaluate(() => {
            const { $anchor, $head, from, to } = window.__upage.probe.view().state.selection
            return {
              anchor: $anchor.parent.textContent, atEnd: $anchor.parentOffset === $anchor.parent.content.size,
              head: $head.parent.textContent, offset: $head.parentOffset,
              selected: $head.doc.textBetween(from, to, '\n'), native: String(getSelection()),
            }
          })
          const up = direction === 'above'
          check(`${tag} 行尾跨行拖选 ${direction}`, drag.anchor === shape.md && drag.atEnd &&
            drag.head === LONG && drag.offset > 0 && drag.offset < LONG.length &&
            drag.selected === (up ? LONG.slice(drag.offset) + '\n' + shape.md : '\n' + LONG.slice(0, drag.offset)) &&
            drag.native.includes(up ? LONG.slice(drag.offset) : LONG.slice(0, drag.offset)), JSON.stringify(drag))
          if (!up && shape.key === 'alias') {
            await page.keyboard.type('X')
            const replacement = await caretInfo(page)
            check(`${tag} 拖选松手直接替换`, replacement.text === shape.md + 'X' + LONG.slice(drag.offset), JSON.stringify(replacement))
          }
        }
      }
      if (shape.key === 'only') {
        await reset()
        g = await geom()
        await page.mouse.click(g.target.right + 60, g.target.y, { delay: 100 })
        await page.keyboard.type('!')
        const typed = await caretInfo(page)
        check(`${tag} 松开即输入，文字追加到双链后`, typed.text === shape.md + '!', JSON.stringify(typed))
      }
      if (shape.key === 'ghost') {
        await reset()
        g = await geom()
        await page.mouse.move(g.target.right + 60, g.target.y)
        await page.mouse.down()
        await page.waitForTimeout(120)
        await page.keyboard.type('x')
        await page.mouse.up()
        await page.waitForTimeout(150)
        const held = await caretInfo(page)
        check(`${tag} 按住鼠标输入不复用旧文档的选区`, held.text === shape.md + 'x', JSON.stringify(held))
      }
      await page.close()
    }
  }
  await browser.close()
  const ok = results.filter((r) => r.ok).length
  console.log(`\n${ok}/${results.length} 通过`)
  process.exit(ok === results.length ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
