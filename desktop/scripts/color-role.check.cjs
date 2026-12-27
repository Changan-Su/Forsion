/**
 * 颜色用法棘轮(AGENTS.md「Genesis 选色」,2026-12-18 立)。规则在 lib/color-role.cjs:
 *  accent-raw    把 var(--accent) 直接当颜色用
 *  hand-mix      color-mix 里手工混 --accent / --accent-ink / --signal,或 rgb()/rgba() 包 --accent-rgb
 *  hover-chroma  悬停(不带选中 / 聚焦语境)改带色的 border / outline / box-shadow
 *  skin-hardcode 选择器按 [data-skin] 写死配色
 * 只扫托管样式的 .css(desktop 渲染层、lcl、mobile、web);主题文件(theme/**、随包主题)整文件跳过;
 * base.css 照扫,只豁免色阶 token 自己的定义。TS / TSX 内联样式不在这一期。
 * 存量进 colorrole-ledger.json:按文件记每一处(选择器 | 规则: 值片段)和理由。出现台账里没有的一处就红;
 * 变少了提示收紧。确有理由的例外手写进该文件条目的 exceptions: [{ "sig": "…", "why": "…" }]。
 * -- --update 只减不增:删掉已经消失的;有新增或有文件解析失败就列出来、以 1 退出、不写文件。
 *
 * 跑:npm run check:colorrole
 */
const fs = require('fs')
const path = require('path')
const { colorRole, ledgerDiff, entryProblems, updateLedger } = require('./lib/color-role.cjs')

const DESKTOP = path.resolve(__dirname, '..')
const REPO = path.resolve(DESKTOP, '..')
const ROOTS = ['desktop/frontend/src', 'lcl', 'mobile/src', 'web/src'].map((r) => path.join(REPO, r))
const LEDGER = path.join(__dirname, 'colorrole-ledger.json')
// 整个文件不在规则里(写明理由)
const EXCLUDE = {
  'desktop/frontend/src/amadeus/theme/lcl/tangu.css': '未被引用的 LCL 早期快照(研究页 #/tangu 的词表),产品不加载',
}
// 主题文件:配色本身在这里定义(skins.css、随包主题);theme/ 下其他 css 是组件覆盖,照常扫
const isThemeFile = (r) => r === 'desktop/frontend/src/theme/skins.css' || /^desktop\/frontend\/src\/theme\/themes\/[^/]+\/theme\.css$/.test(r) || r === 'desktop/frontend/src/amadeus/theme/themes/dreamer/theme.css'
const SKIP_FILE = /(\.test\.tsx?$|[Hh]arness[^/]*\.tsx?$|\/harness\/|\/fixtures\/)/

const rel = (f) => path.relative(REPO, f).replace(/\\/g, '/')
function walk(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'out' || e.name.startsWith('.')) return []
    const f = path.join(dir, e.name)
    if (e.isDirectory()) return walk(f)
    return /\.css$/.test(e.name) && !SKIP_FILE.test(rel(f)) ? [f] : []
  })
}

// ── 扫描
const fails = []
const sites = {} // file → [hit]
for (const root of ROOTS) for (const f of walk(root)) {
  const r = rel(f)
  if (EXCLUDE[r] || isThemeFile(r)) continue
  let hits
  try { hits = colorRole(fs.readFileSync(f, 'utf8'), r) } catch (e) { fails.push(`${r}:解析失败 ${e.message}`); continue }
  if (hits.length) sites[r] = hits
}

// ── 台账
const ledger = fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, 'utf8')) : {}
const files = Object.keys(sites).sort()
const total = files.reduce((a, f) => a + sites[f].length, 0)
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const line = (f, h) => `${f}:${h.line} ${h.selector} — ${h.problem}。${h.hint}\n      sig: ${JSON.stringify(h.sig)}`
const HOW = '选色规则见 AGENTS.md「Genesis 选色」。改成具名 token;确有理由的例外手写进 scripts/colorrole-ledger.json 该文件条目的\n' +
  '  "exceptions": [{ "sig": <上面那行 sig>, "why": "<理由>" }](--update 不会替你加)'
if (process.argv.includes('--update')) {
  const { next, extra } = updateLedger(ledger, sites)
  if (fails.length || extra.length) {
    console.error('colorrole --update 没写台账(只减不增):\n  ✗ ' + [...fails, ...extra.map((x) => line(x.file, x.hit))].join('\n  ✗ '))
    if (extra.length) console.error(HOW)
    process.exit(1)
  }
  fs.writeFileSync(LEDGER, JSON.stringify(next, null, 2) + '\n')
  console.log(`colorrole: 台账已收紧(${Object.keys(next).length} 个文件)`)
  process.exit(0)
}
const notes = []
let extras = 0
for (const f of [...new Set([...files, ...Object.keys(ledger)])].sort()) {
  const d = ledgerDiff(sites[f] || [], ledger[f])
  for (const h of d.extra) { fails.push(line(f, h)); extras++ }
  const gone = d.gone.length + d.goneExceptions.length
  if (gone && sites[f]) notes.push(`${f}:${gone} 处例外已经没了,可以收紧台账(-- --update)`)
  else if (gone) notes.push(`${f}:已经没有例外,可以从台账删掉(-- --update)`)
  if (ledger[f]) for (const p of entryProblems(ledger[f])) fails.push(`${f}:${clip(p, 200)}`)
}
for (const n of notes) console.log('  · ' + n)
if (fails.length) {
  console.error('check:colorrole 失败:\n  ✗ ' + fails.join('\n  ✗ '))
  console.error(extras ? HOW : '选色规则见 AGENTS.md「Genesis 选色」')
  process.exit(1)
}
const byRule = {}
for (const f of files) for (const h of sites[f]) byRule[h.rule] = (byRule[h.rule] || 0) + 1
console.log(`check:colorrole ok(台账 ${total} 处存量都在册:${Object.entries(byRule).map(([k, v]) => `${k} ${v}`).join(' / ') || '无'})`)
