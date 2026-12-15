// followAnchor(lcl/engine/menuAnchor.tsx)在真 Chromium 里的落位实测:锚在元素上的浮层(原生 popover、
// 插件 ctx.ui.popover)要一直在窗口里 —— 内容在打开之后才渲染、之后又异步长高、端级 CSS zoom、浮层自带 CSS 高度上限。
// 起因:2026-11-08 日历待办的日期 / 关联笔记弹层打开后只量一次高度(量到空壳),从吸底输入框往下开、掉出窗口。
//
// 用法:npm run check:followanchor(不需要起 dev server:esbuild 现打一个只含 menuAnchor 的页面)
// 负对照:FOLLOW_ANCHOR_NEG=1 换成「打开后 rAF 量一次」的旧写法,必须红。
const path = require('path')
const { build } = require('esbuild')
const { chromium } = require('playwright-core')

const { findChromium } = require('./lib/find-chromium.cjs')

const NEG = process.env.FOLLOW_ANCHOR_NEG === '1'
const results = []
const check = (name, ok, detail) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`) }

const ENTRY = `
import { followAnchor, zoomOf } from ${JSON.stringify(path.resolve(__dirname, '../../lcl/engine/menuAnchor.tsx'))}
// 旧写法(负对照):打开后下一帧量一次高度决定翻不翻,之后不再管
function onceAfterOpen(p, anchor) {
  const r = anchor.getBoundingClientRect(), z = zoomOf(anchor)
  p.style.left = Math.max(8, Math.min(r.left, innerWidth - p.offsetWidth * z - 8)) / z + 'px'
  p.style.top = (r.bottom + 4) / z + 'px'
  requestAnimationFrame(() => {
    const h = p.offsetHeight * z
    if (r.bottom + 4 + h > innerHeight - 8) p.style.top = (r.top - h - 4 > 8 ? r.top - h - 4 : Math.max(8, innerHeight - h - 8)) / z + 'px'
  })
  return () => {}
}
const follow = ${NEG ? 'onceAfterOpen' : 'followAnchor'}
window.openPop = ({ anchorTop, rows, lateRows, cap, width, minWidth, inlineMax, boxes = 0, anchorLeft = 600 }) => {
  document.body.innerHTML = ''
  const a = document.createElement('button')
  a.textContent = 'anchor'
  a.style.cssText = 'position:fixed;left:' + anchorLeft + 'px;width:28px;height:28px;top:' + anchorTop + 'px'
  const p = document.createElement('div')
  p.setAttribute('popover', 'auto')
  p.style.cssText = 'position:fixed;inset:auto;margin:0;width:260px;padding:6px;overflow:auto;border:1px solid #888'
  if (cap) { const st = document.createElement('style'); st.textContent = '.capped{max-height:' + cap + '}'; document.head.append(st); p.className = 'capped' } // 上限来自样式表(内联值会被 followAnchor 当成上一轮写的清掉)
  // 横向:固定宽(笔记双链悬停卡 .amx-hoverprev 是 width:380px)/ 样式表 min-width / 调用方自己的内联 max-width
  if (width) p.style.width = width
  if (minWidth) { const st = document.createElement('style'); st.textContent = '.minw{min-width:' + minWidth + '}'; document.head.append(st); p.classList.add('minw') }
  if (inlineMax) p.style.maxWidth = inlineMax
  document.body.append(a, p)
  p.showPopover()
  window.stop = follow(p, a)
  // 内容在 toggle 之后才到(React 的 {shown && children}),再过一会儿异步长高(笔记列表)
  setTimeout(() => {
    for (let i = 0; i < rows; i++) p.append(Object.assign(document.createElement('div'), { textContent: 'row ' + i, style: 'height:30px' }))
    // 随宽度折行的内容:170 宽的块,380 宽时一行两块、封到 330 后一行一块 → 封宽前后高度差一倍
    for (let i = 0; i < boxes; i++) p.append(Object.assign(document.createElement('span'), { textContent: 'box ' + i, style: 'display:inline-block;vertical-align:top;width:170px;height:40px' }))
  }, 30)
  setTimeout(() => { for (let i = 0; i < lateRows; i++) p.append(Object.assign(document.createElement('div'), { textContent: 'late ' + i, style: 'height:30px' })) }, 200)
}
window.measure = () => {
  const p = document.querySelector('[popover]'), a = document.querySelector('button')
  const r = p.getBoundingClientRect(), b = a.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height, scroll: p.scrollHeight > p.clientHeight + 1, aTop: b.top, aBottom: b.bottom, vh: innerHeight, vw: innerWidth, inlineMax: p.style.maxWidth }
}
`

async function main() {
  const out = await build({ stdin: { contents: ENTRY, resolveDir: __dirname, loader: 'tsx' }, bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent', nodePaths: [path.join(__dirname, '../node_modules')] })
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0"></body><script>${out.outputFiles[0].text}</script>`
  const browser = await chromium.launch({ executablePath: findChromium() })
  try {
    for (const z of [1, 1.1]) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 720 } })
      await page.setContent(html)
      if (z !== 1) await page.evaluate((v) => { document.body.style.zoom = String(v) }, z)
      const vhLocal = 720 / z
      const run = async (name, o, expect) => {
        await page.evaluate((x) => window.openPop(x), o)
        await page.waitForTimeout(400)
        const m = await page.evaluate(() => window.measure())
        const inside = m.top >= 7.5 && m.bottom <= m.vh - 7.5
        check(`zoom ${z}: ${name}`, inside && expect(m), `top ${m.top.toFixed(1)} bottom ${m.bottom.toFixed(1)} of ${m.vh}; anchor ${m.aTop.toFixed(1)}–${m.aBottom.toFixed(1)}${m.scroll ? '; scrolls' : ''}`)
      }
      // 锚点贴窗口底(吸底输入框):内容晚到 → 必须翻到上方、底边贴锚点上沿
      await run('anchor at the bottom, content arrives late → opens above', { anchorTop: vhLocal - 60, rows: 10, lateRows: 0 }, (m) => m.bottom <= m.aTop + 0.5)
      // 同上,之后异步又长高 → 仍在窗口里、仍在锚点上方
      await run('content grows later → re-placed, still above', { anchorTop: vhLocal - 60, rows: 3, lateRows: 8 }, (m) => m.bottom <= m.aTop + 0.5)
      // 锚点在顶部 → 往下开
      await run('anchor near the top → opens below', { anchorTop: 60, rows: 10, lateRows: 0 }, (m) => m.top >= m.aBottom - 0.5)
      // 比两侧都高 → 放在空间大的一侧,封顶并在里面滚
      await run('taller than either side → capped on the roomier side and scrolls', { anchorTop: vhLocal / 2, rows: 40, lateRows: 0 }, (m) => m.scroll && m.bottom <= m.aTop + 0.5)
      // 浮层自带 CSS 上限(.plugin-popover 的 min(70vh, 520px))不被放大
      await run('own CSS max-height is kept', { anchorTop: 40, rows: 40, lateRows: 0, cap: '300px' }, (m) => Math.abs(m.h - (300 + 14) * z) < 2 && m.scroll) // content-box:300 + 内边距 12 + 边框 2
      // 视口相对的 CSS 上限(70vh)随窗口变:先在矮窗口里开,再把窗口拉高,上限要跟着放开
      await page.setViewportSize({ width: 1200, height: 400 })
      await page.evaluate(() => window.openPop({ anchorTop: 20, rows: 40, lateRows: 0, cap: '70vh' }))
      await page.waitForTimeout(400)
      await page.setViewportSize({ width: 1200, height: 900 })
      await page.waitForTimeout(400)
      const g = await page.evaluate(() => window.measure())
      check(`zoom ${z}: viewport-relative CSS cap follows a window resize`, g.h > 0.7 * 900 - 4 - 2 && g.bottom <= g.vh - 7.5, `h ${g.h.toFixed(1)} of ${g.vh}`)
      // 比窗口还宽(12-08 窄窗口):原来只把左缘夹进来,固定宽的浮层右边照样伸出窗口 → 要封宽;
      // 样式表 min-width 比窗口还大时一并放开(否则 max-width 被它压过);窗口放宽后撤掉上限,调用方自己的内联 max-width 原样回来
      const narrow = async (name, o) => {
        await page.setViewportSize({ width: 360, height: 720 })
        await page.evaluate((x) => window.openPop(x), o)
        await page.waitForTimeout(400)
        const m = await page.evaluate(() => window.measure())
        // 宽度要正好封到可用宽(窗口 − 两侧 8px × zoom):只看「没出窗」会放过地板放成 0、面板缩回内容宽的写法
        const avail = m.vw - 16 * z
        check(`zoom ${z}: ${name} → fits a 360px window at the full available width`, m.left >= 7.5 && m.right <= m.vw - 7.5 && Math.abs(m.w - avail) < 1.5, `left ${m.left.toFixed(1)} right ${m.right.toFixed(1)} w ${m.w.toFixed(1)} (avail ${avail.toFixed(1)}) of ${m.vw}`)
        return m
      }
      await narrow('fixed 380px width', { anchorTop: 60, anchorLeft: 40, rows: 3, lateRows: 0, width: '380px' })
      await narrow('stylesheet min-width 380px', { anchorTop: 60, anchorLeft: 40, rows: 3, lateRows: 0, width: 'auto', minWidth: '380px' })
      await narrow("caller's inline max-width 500px", { anchorTop: 60, anchorLeft: 40, rows: 3, lateRows: 0, width: '380px', inlineMax: '500px' })
      await page.setViewportSize({ width: 1200, height: 720 })
      await page.waitForTimeout(400)
      const back = await page.evaluate(() => window.measure())
      check(`zoom ${z}: window widened again → natural 380px width and the caller's inline max-width are back`, Math.abs(back.w - (380 + 14) * z) < 2 && back.inlineMax === '500px', `w ${back.w.toFixed(1)} inline max-width ${back.inlineMax || '(none)'}`)
      // 封宽期间调用方自己把 max-width 收到 250:立刻生效(不被这里压的地板顶住),停止跟随时也不被旧快照盖回去(Codex 评审 12-08)
      await narrow('fixed 380px width, before the caller narrows it', { anchorTop: 60, anchorLeft: 40, rows: 3, lateRows: 0, width: '380px' })
      await page.evaluate(() => { document.querySelector('[popover]').style.maxWidth = '250px' })
      await page.waitForTimeout(300)
      const c = await page.evaluate(() => { const m = window.measure(); window.stop(); return { ...m, after: document.querySelector('[popover]').style.maxWidth } })
      check(`zoom ${z}: caller narrows max-width to 250px while capped → takes effect and survives stopping`, Math.abs(c.w - (250 + 14) * z) < 2 && c.after === '250px', `w ${c.w.toFixed(1)} inline max-width after stop ${c.after || '(none)'}`)
      // 封宽后在浮层里滚到底:滚动触发的落位不许撤掉上限重量 —— 按自然宽布局一次内容只有一半高,scrollTop 被夹回 0(Codex 评审 12-08)
      await narrow('fixed 380px width with wrapping content', { anchorTop: 20, anchorLeft: 40, rows: 0, lateRows: 0, width: '380px', cap: '300px', boxes: 12 })
      const sc = await page.evaluate(async () => {
        const p = document.querySelector('[popover]')
        p.scrollTop = p.scrollHeight
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        return { top: p.scrollTop, max: p.scrollHeight - p.clientHeight }
      })
      check(`zoom ${z}: scrolled to the bottom of a width-capped popover → stays at the bottom`, sc.max > 50 && sc.top >= sc.max - 1.5, `scrollTop ${sc.top.toFixed(1)} of ${sc.max.toFixed(1)}`)
      await page.close()
    }
  } finally { await browser.close() }
  const fails = results.filter((x) => !x).length
  console.log(`\n${results.length - fails}/${results.length} passed${NEG ? '(负对照:应当有红)' : ''}`)
  process.exit(NEG ? (fails ? 0 : 1) : fails ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
