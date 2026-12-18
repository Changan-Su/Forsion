/**
 * 颜色用法棘轮(AGENTS.md「Genesis 选色」,2026-12-18 立)。规则在 lib/color-role.cjs:
 *  accent-raw    把 var(--accent) 直接当颜色用
 *  hand-mix      color-mix 里手工混 --accent / --accent-ink / --signal,或 rgb()/rgba() 包 --accent-rgb
 *  hover-chroma  悬停(不带选中 / 聚焦语境)改带色的 border / outline / box-shadow
 *  skin-hardcode 选择器按 [data-skin] 写死配色
 * 只扫托管样式的 .css(desktop 渲染层、lcl、mobile、web);主题文件(theme/**、随包主题)整文件跳过;
 * base.css 照扫,只豁免色阶 token 自己的定义。TS / TSX 内联样式不在这一期。
 * 存量进 colorrole-ledger.json:按文件记每一处(选择器 | 规则: 值片段)和理由。出现台账里没有的一处就红;
 * 变少了提示收紧。-- --update 按现状重写:删掉已经消失的,有新增的文件理由改成 TODO(必须重写理由才过)。
 *
 * 跑:npm run check:colorrole
 */
const fs = require('fs')
const path = require('path')
const { colorRole } = require('./lib/color-role.cjs')

const DESKTOP = path.resolve(__dirname, '..')
const REPO = path.resolve(DESKTOP, '..')
const ROOTS = ['desktop/frontend/src', 'lcl', 'mobile/src', 'web/src'].map((r) => path.join(REPO, r))
const LEDGER = path.join(__dirname, 'colorrole-ledger.json')
// 整个文件不在规则里(写明理由)
const EXCLUDE = {
  'desktop/frontend/src/amadeus/theme/lcl/tangu.css': '未被引用的 LCL 早期快照(研究页 #/tangu 的词表),产品不加载',
}
// 主题文件:配色本身在这里定义(skins.css、随包主题)
const isThemeFile = (r) => r.startsWith('desktop/frontend/src/theme/') || /^desktop\/frontend\/src\/theme\/themes\/[^/]+\/theme\.css$/.test(r) || r === 'desktop/frontend/src/amadeus/theme/themes/dreamer/theme.css'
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
const diff = (now, was) => { const left = [...was]; const extra = []; for (const h of now) { const i = left.indexOf(h.sig); if (i >= 0) left.splice(i, 1); else extra.push(h) } return { extra, gone: left } }
if (process.argv.includes('--update')) {
  const next = {}
  for (const f of files) {
    const was = ledger[f] || { why: '', items: [] }
    const { extra } = diff(sites[f], was.items || [])
    const why = extra.length || !was.why ? `TODO: 写明为什么不能走具名色阶${was.why ? `(原理由:${was.why.replace(/^TODO[^:]*:\s*/, '')})` : ''}` : was.why
    next[f] = { why, items: sites[f].map((h) => h.sig).sort() }
  }
  fs.writeFileSync(LEDGER, JSON.stringify(next, null, 2) + '\n')
  console.log(`colorrole: 台账已写入(${files.length} 个文件,${total} 处)`)
  for (const [f, e] of Object.entries(next)) if (e.why.startsWith('TODO')) console.log(`  ! ${f} 有新增例外或没写理由:重写 why 才能过`)
  process.exit(fails.length ? 1 : 0)
}
const notes = []
for (const f of files) {
  const { extra, gone } = diff(sites[f], ledger[f]?.items || [])
  for (const h of extra) fails.push(`${f}:${h.line} ${h.selector} — ${h.problem}。${h.hint}`)
  if (gone.length) notes.push(`${f}:${gone.length} 处例外已经没了,可以收紧台账(-- --update)`)
  if (ledger[f] && (!ledger[f].why || ledger[f].why.startsWith('TODO'))) fails.push(`${f}:台账里没写理由`)
}
for (const f of Object.keys(ledger)) if (!(f in sites)) notes.push(`${f}:已经没有例外,可以从台账删掉(-- --update)`)
for (const n of notes) console.log('  · ' + n)
if (fails.length) {
  console.error('check:colorrole 失败:\n  ✗ ' + fails.join('\n  ✗ '))
  console.error('选色规则见 AGENTS.md「Genesis 选色」;确属例外的写进 scripts/colorrole-ledger.json 并写明理由')
  process.exit(1)
}
const byRule = {}
for (const f of files) for (const h of sites[f]) byRule[h.rule] = (byRule[h.rule] || 0) + 1
console.log(`check:colorrole ok(台账 ${total} 处存量都在册:${Object.entries(byRule).map(([k, v]) => `${k} ${v}`).join(' / ') || '无'})`)
