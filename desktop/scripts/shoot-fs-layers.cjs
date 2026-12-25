// 用法:node desktop/scripts/shoot-fs-layers.cjs [--plan <方案 instrument 目录>] [--out <png 目录>] [--only <前缀>] [--html <卡片片段.html> [--theme light|dark|sage] [--width 700]]
/**
 * fs-layers 出图仪器(12-18):无头 Chromium 照卡片宿主的做法拼文档 —— 本检出自己的 sketch.css + sketchFigures.js + 方案目录里量好的 --fs-* 值
 * (.tokens.json;--fs-signal 取其中的 host--signal),不注入方案原型的 proto.css / proto.js。不起 Electron。
 * 场景取固定夹具 fixtures/fs-layers-scenes.json(four 亮 / 暗 / 375、arch、five);--html 渲染任意卡片片段(live 台架 visuallayers 的成品)。
 * --html 的片段是模型产物,而这里没有产品的 iframe sandbox:注入前剥掉所有非 application/json 的 <script> 和 on* 属性,
 * head 第一位放 CSP(default-src 'none'),页面上的网络请求一律拦掉。
 * 断言:无 [role=alert](部件没判非法)、无横向溢出、--fs-ly-n 符合宽度(700 宽四栏 = 2、375 宽 = 1);有 badge 时其颜色 = --fs-signal。
 * 方案目录(只取 .tokens.json)缺省从本文件往上逐级找 docs/ToBeImproved/IntelligentUI示意图组件方案_2026-12-18/instrument,也可用 --plan 或 FS_LAYERS_PLAN 指定。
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
    if (fs.existsSync(path.join(p, '.tokens.json'))) return p
    if (path.dirname(dir) === dir) break
  }
  throw new Error(`方案目录没找到:用 --plan <dir> 或 FS_LAYERS_PLAN 指定(要有 .tokens.json,缺就在该目录跑 node tokens.cjs)`)
}
const PLAN = findPlan()
const OUT = path.resolve(opt('out') || path.join(os.tmpdir(), 'shoot-fs-layers'))
fs.mkdirSync(OUT, { recursive: true })
const T = JSON.parse(fs.readFileSync(path.join(PLAN, '.tokens.json'), 'utf8'))
const COMPONENTS = path.resolve(__dirname, '../frontend/src/components')
const sketchCss = fs.readFileSync(path.join(COMPONENTS, 'sketch.css'), 'utf8')
// 与卡片宿主(sketchWrapper)一样,先注入唯一一份校验 fsLayersIssue 再跑 sketchFigures.js:esbuild 现转 contracts 里的 TS,
// 取出 layersFigureIssue 的源码(函数自包含,toString 单独能跑)
const figures = (() => {
  const src = path.resolve(__dirname, '../../tangu-agent/src/contracts/intelligentUiLayers.ts')
  const { code } = require('esbuild').transformSync(fs.readFileSync(src, 'utf8'), { loader: 'ts', format: 'cjs' })
  const mod = { exports: {} }
  new Function('module', 'exports', code)(mod, mod.exports)
  return `const fsLayersIssue = (${mod.exports.layersFigureIssue.toString()});\n${fs.readFileSync(path.join(COMPONENTS, 'sketchFigures.js'), 'utf8')}`
})()
const { chromium } = require('playwright-core')

const doc = (theme, body) => {
  const t = T[theme]
  if (!t) throw new Error(`tokens 里没有主题 ${theme}`)
  const vars = Object.entries(t).filter(([k]) => k.startsWith('--fs-')).map(([k, v]) => `${k}:${v}`).join(';')
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8"><style>:root{${vars};--fs-signal:${t['host--signal']};color-scheme:${t['color-scheme']}}html{background:${t['host--bg']}}</style>` +
    `<style>${sketchCss}</style><script>${figures}</script></head><body>${body}</body></html>`
}

const CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
const JSON_TYPE = /\btype\s*=\s*(?:"\s*application\/json\s*"|'\s*application\/json\s*'|application\/json(?=[\s/>]|$))/i
// 模型产物只留数据:可执行的 <script>(含没写 type 的)、内联事件属性都剥掉,application/json 的数据脚本原样留给部件读
const sanitize = (html) => html
  .replace(/<script\b([^>]*)>[\s\S]*?(?:<\/script\s*>|$)/gi, (all, attrs) => (JSON_TYPE.test(attrs) ? all : ''))
  .replace(/(<[a-z][^>]*?)\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1')
const card = (data) => `<fs-layers><script type="application/json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script></fs-layers>`

const SHOTS = [] // [name, theme, width, body, expectN | null]
const htmlFile = opt('html')
if (htmlFile) {
  SHOTS.push([path.basename(htmlFile).replace(/\.[^.]+$/, ''), opt('theme') || 'light', Number(opt('width')) || 700, sanitize(fs.readFileSync(path.resolve(htmlFile), 'utf8')), null])
} else {
  const F = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'fs-layers-scenes.json'), 'utf8'))
  SHOTS.push(['A-four', 'light', 700, card(F.four), 2], ['A-four-dark', 'dark', 700, card(F.four), 2], ['A-four-375', 'light', 375, card(F.four), 1],
    ['A-arch', 'light', 700, card(F.arch), 1], ['A-five', 'light', 700, card(F.five), 2])
}

;(async () => {
  const only = opt('only')
  const browser = await chromium.launch()
  let failed = 0
  for (const [name, theme, width, body, expectN] of SHOTS) {
    if (only && !name.startsWith(only)) continue
    const page = await browser.newPage({ viewport: { width, height: 100 }, deviceScaleFactor: 2 })
    const errs = []
    const blocked = []
    await page.route('**/*', (route) => { blocked.push(route.request().url()); return route.abort() })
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
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} ${theme} ${width} h=${r.height} n=${r.n.join(',')} badges=${r.badges}${blocked.length ? ` 拦下请求 ${blocked.length} 个` : ''}${problems.length ? ` — ${problems.join(';')}` : ''}\n     ${file}`)
    await page.close()
  }
  await browser.close()
  if (failed) { console.error(`${failed} 张没过断言`); process.exit(1) }
})().catch((e) => { console.error(e); process.exit(1) })
