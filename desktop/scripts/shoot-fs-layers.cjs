// 用法:node desktop/scripts/shoot-fs-layers.cjs [--plan <方案 instrument 目录>] [--out <png 目录>] [--only <前缀>] [--html <卡片片段.html> [--theme light|dark|sage] [--width 700]]
/**
 * fs-layers 出图仪器(12-18):无头 Chromium 照卡片宿主的做法拼文档 —— 本检出自己的 sketch.css + sketchFigures.js + 方案目录里量好的 --fs-* 值
 * (.tokens.json;--fs-signal 取其中的 host--signal),不注入方案原型的 proto.css / proto.js。不起 Electron。
 * 场景取方案目录的 scenes.cjs(A.four 亮 / 暗 / 375、A.arch、A.five);--html 渲染任意卡片片段(live 台架 visuallayers 的成品)。
 * 断言:无 [role=alert](部件没判非法)、无横向溢出、--fs-ly-n 符合宽度(700 宽四栏 = 2、375 宽 = 1);有 badge 时其颜色 = --fs-signal。
 * 方案目录缺省从本文件往上逐级找 docs/ToBeImproved/IntelligentUI示意图组件方案_2026-12-18/instrument,也可用 --plan 或 FS_LAYERS_PLAN 指定。
 */
const fs = require('fs'), path = require('path'), os = require('os')

const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const PLAN_REL = path.join('docs', 'ToBeImproved', 'IntelligentUI示意图组件方案_2026-12-18', 'instrument')
function findPlan() {
  const given = opt('plan') || process.env.FS_LAYERS_PLAN
  if (given) return path.resolve(given)
  for (let dir = __dirname; ; dir = path.dirname(dir)) {
    const p = path.join(dir, PLAN_REL)
    if (fs.existsSync(path.join(p, 'scenes.cjs'))) return p
    if (path.dirname(dir) === dir) break
  }
  throw new Error(`方案目录没找到:用 --plan <dir> 或 FS_LAYERS_PLAN 指定(要有 scenes.cjs 与 .tokens.json,后者缺就在该目录跑 node tokens.cjs)`)
}
const PLAN = findPlan()
const OUT = path.resolve(opt('out') || path.join(os.tmpdir(), 'shoot-fs-layers'))
fs.mkdirSync(OUT, { recursive: true })
const T = JSON.parse(fs.readFileSync(path.join(PLAN, '.tokens.json'), 'utf8'))
const COMPONENTS = path.resolve(__dirname, '../frontend/src/components')
const sketchCss = fs.readFileSync(path.join(COMPONENTS, 'sketch.css'), 'utf8')
const figures = fs.readFileSync(path.join(COMPONENTS, 'sketchFigures.js'), 'utf8')
const { chromium } = require('playwright-core')

const doc = (theme, body) => {
  const t = T[theme]
  if (!t) throw new Error(`tokens 里没有主题 ${theme}`)
  const vars = Object.entries(t).filter(([k]) => k.startsWith('--fs-')).map(([k, v]) => `${k}:${v}`).join(';')
  return `<!doctype html><html><head><meta charset="utf-8"><style>:root{${vars};--fs-signal:${t['host--signal']};color-scheme:${t['color-scheme']}}html{background:${t['host--bg']}}</style>` +
    `<style>${sketchCss}</style><script>${figures}</script></head><body>${body}</body></html>`
}

// 方案原型的 A.four 里 C 栏有一层只含 1 个框的 row;产品口径 row 为 2–5 个(1 个会判非法),出图前把它换成普通层并在输出里注明。
function normalizeRows(html, notes) {
  return html.replace(/(<fs-layers\b[^>]*>\s*<script\b[^>]*>)([\s\S]*?)(<\/script>)/g, (all, open, json, close) => {
    let d; try { d = JSON.parse(json) } catch { return all }
    let changed = 0
    for (const c of d.columns || []) c.layers = (c.layers || []).map((L) => (L && Array.isArray(L.row) && L.row.length === 1 ? (changed++, { ...L.row[0] }) : L))
    if (!changed) return all
    notes.push(`${changed} 处单框 row 改成普通层`)
    return open + JSON.stringify(d) + close
  })
}

const SHOTS = [] // [name, theme, width, body, expectN | null]
const htmlFile = opt('html')
if (htmlFile) {
  SHOTS.push([path.basename(htmlFile).replace(/\.[^.]+$/, ''), opt('theme') || 'light', Number(opt('width')) || 700, fs.readFileSync(path.resolve(htmlFile), 'utf8'), null])
} else {
  const S = require(path.join(PLAN, 'scenes.cjs'))
  SHOTS.push(['A-four', 'light', 700, S.A.four, 2], ['A-four-dark', 'dark', 700, S.A.four, 2], ['A-four-375', 'light', 375, S.A.four, 1],
    ['A-arch', 'light', 700, S.A.arch, 1], ['A-five', 'light', 700, S.A.five, 2])
}

;(async () => {
  const only = opt('only')
  const browser = await chromium.launch()
  let failed = 0
  for (const [name, theme, width, rawBody, expectN] of SHOTS) {
    if (only && !name.startsWith(only)) continue
    const notes = [], body = htmlFile ? rawBody : normalizeRows(rawBody, notes) // --html(模型成品)原样渲染,单框 row 就该报 role=alert
    const page = await browser.newPage({ viewport: { width, height: 100 }, deviceScaleFactor: 2 })
    const errs = []
    page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()))
    await page.setContent(doc(theme, body))
    await page.waitForTimeout(400)
    const file = path.join(OUT, `${name}.png`)
    await page.screenshot({ path: file, fullPage: true })
    const r = await page.evaluate((signal) => {
      const probe = document.createElement('span'); probe.style.color = signal; document.body.append(probe)
      const want = getComputedStyle(probe).color; probe.remove()
      const badges = [...document.querySelectorAll('.fs-ly-badge')].map((b) => getComputedStyle(b).color)
      return {
        alerts: document.querySelectorAll('[role=alert]').length,
        overflow: document.documentElement.scrollWidth > innerWidth,
        figures: document.querySelectorAll('fs-layers').length,
        n: [...document.querySelectorAll('.fs-ly-cols')].map((g) => Number(g.style.getPropertyValue('--fs-ly-n'))),
        badgeOk: badges.every((c) => c === want), badges: badges.length,
        height: document.documentElement.scrollHeight,
      }
    }, T[theme]['host--signal'])
    const problems = []
    if (r.alerts) problems.push(`role=alert ×${r.alerts}`)
    if (r.overflow) problems.push('横向溢出')
    if (!r.figures) problems.push('没有 fs-layers')
    if (expectN != null && !(r.n.length && r.n.every((n) => n === expectN))) problems.push(`--fs-ly-n=${r.n.join(',')} 应为 ${expectN}`)
    if (!r.badgeOk) problems.push('badge 颜色不是 --fs-signal')
    if (errs.length) problems.push(`页面报错:${errs.join(' | ')}`)
    if (problems.length) failed++
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} ${theme} ${width} h=${r.height} n=${r.n.join(',')} badges=${r.badges}${notes.length ? ` (${notes.join(';')})` : ''}${problems.length ? ` — ${problems.join(';')}` : ''}\n     ${file}`)
    await page.close()
  }
  await browser.close()
  if (failed) { console.error(`${failed} 张没过断言`); process.exit(1) }
})().catch((e) => { console.error(e); process.exit(1) })
