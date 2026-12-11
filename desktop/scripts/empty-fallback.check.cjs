/**
 * 「非列表响应当空列表」棘轮(读失败 ≠ 空)。
 *
 * 约定:服务端 / 引擎 / IPC 回来的东西不是数组时,services 层要抛错(界面显示错误和重试),
 * 不许静默换成 [] 往下走 —— 那样界面只会显示「暂无」,用户看不出是坏了。做法参照 services/marketAddons.ts:
 *   if (!Array.isArray(json?.items)) throw new Error('Unexpected … answer')
 *
 * 本脚本扫 desktop/frontend/src/services 下的 .ts / .tsx(不含测试),用 TypeScript AST 找三种写法:
 *  1. Array.isArray(x) ? x : [](以及 !Array.isArray(x) ? [] : x):不论 x 是什么都算;
 *  2. x ?? [] / x || []:只在 x 的根是「远端结果」时算 ——
 *     .then(r => …) 回调的第一个参数,或在同一个函数里由 `await 某调用` 赋值的变量,或就地的 (await 某调用);
 *     参数、Map.get、入参对象的可选字段(params.attachments || [])不算。
 * 确实可以当空的(字段本来就是可选的、缺省就是没有),在同一行或上一行写显式豁免并带理由:
 *     // empty-fallback-ok: 服务端旧版本不返回这个字段,缺省就是没有
 * 例外进 empty-fallback-ledger.json:按文件记每一处(所在函数 | 表达式)和一行理由;理由可以写「待修:…」。
 * 出现台账里没有的一处就红;换掉一处也算新的;变少了提示收紧。-- --update 按现状重写:
 * 已经消失的删掉,新增的理由写成 TODO(必须改写理由才过)。
 * 范围只管 services/:整个前端还有大量同样写法,全扫会大面积误报。
 *
 * 跑:npm run check:emptyfallback
 */
const fs = require('fs')
const path = require('path')
const ts = require('typescript')

const DESKTOP = path.resolve(__dirname, '..')
const REPO = path.resolve(DESKTOP, '..')
const SCAN_ROOT = path.join(DESKTOP, 'frontend/src/services')
const LEDGER = path.join(__dirname, 'empty-fallback-ledger.json')
const SKIP_FILE = /\.(test|spec)\.tsx?$|\.d\.ts$/
const EXEMPT_AT = /\/\/\s*empty-fallback-ok:\s*\S/
const PRINTER = ts.createPrinter({ removeComments: true })
const RULE = '远端返回的不是数组时要抛错让界面显示错误 / 重试,不要换成 [] 显示「暂无」(参照 services/marketAddons.ts);' +
  '字段本来就可选的,在同一行或上一行写 `// empty-fallback-ok: <理由>`;实在要留进 scripts/empty-fallback-ledger.json 写理由'

const unwrap = (n) => {
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n)))) n = n.expression
  return n
}
const isEmptyArray = (n) => { n = unwrap(n); return !!n && ts.isArrayLiteralExpression(n) && n.elements.length === 0 }
const isFn = (n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isConstructorDeclaration(n)
const isArrayIsArray = (n) => {
  n = unwrap(n)
  return !!n && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
    ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'Array' && n.expression.name.text === 'isArray'
}
// Array.isArray(x),或 a && Array.isArray(x) && … 这种「全成立才取 x」的条件
const guardsIsArray = (n) => {
  n = unwrap(n)
  if (isArrayIsArray(n)) return true
  return !!n && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && (guardsIsArray(n.left) || guardsIsArray(n.right))
}
const isAwaitCall =(n) => { n = unwrap(n); return !!n && ts.isAwaitExpression(n) && !!unwrap(n.expression) && ts.isCallExpression(unwrap(n.expression)) }
// x.a?.b[0]! → 根节点(标识符或 await 表达式)
const rootOf = (n) => {
  n = unwrap(n)
  while (n && (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n))) n = unwrap(n.expression)
  return n
}
const isThenCallback = (fn) => {
  let a = fn
  while (a.parent && ts.isParenthesizedExpression(a.parent)) a = a.parent
  const call = a.parent
  return !!call && ts.isCallExpression(call) && call.arguments[0] === a &&
    ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'then'
}
// 绑定里的名字:r、{ items }、[a, { b }]
const bindNames = (name, set = new Set()) => {
  if (ts.isIdentifier(name)) set.add(name.text)
  else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) for (const el of name.elements) if (ts.isBindingElement(el)) bindNames(el.name, set)
  return set
}
// 这个函数里哪些名字装的是远端结果(按函数算,不分块作用域)
const remoteNamesCache = new WeakMap()
function remoteNames(fn) {
  if (remoteNamesCache.has(fn)) return remoteNamesCache.get(fn)
  const names = new Set()
  if (isThenCallback(fn) && fn.parameters[0]) bindNames(fn.parameters[0].name, names)
  const visit = (n) => {
    if (n !== fn && isFn(n)) return // 内层函数自己管
    if (ts.isVariableDeclaration(n) && n.initializer && isAwaitCall(n.initializer)) bindNames(n.name, names)
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && isAwaitCall(n.right)) names.add(n.left.text)
    ts.forEachChild(n, visit)
  }
  if (fn.body) visit(fn.body)
  remoteNamesCache.set(fn, names)
  return names
}
function isRemote(expr) {
  const root = rootOf(expr)
  if (!root) return false
  if (ts.isAwaitExpression(root)) return isAwaitCall(root)
  if (!ts.isIdentifier(root)) return false
  for (let p = expr.parent; p; p = p.parent) {
    if (!isFn(p)) continue
    // 名字在这一层被参数遮住了(且不是 then 回调的那个参数)→ 不是远端结果
    const shadow = p.parameters.some((q) => bindNames(q.name).has(root.text))
    if (remoteNames(p).has(root.text)) return true
    if (shadow) return false
  }
  return false
}
function enclosingName(n) {
  for (let p = n.parent; p; p = p.parent) {
    if ((ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p)) && p.name) {
      const owner = ts.isClassLike(p.parent) && p.parent.name ? p.parent.name.text + '.' : ''
      return owner + p.name.getText()
    }
    if ((ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p)) && p.name) return p.name.getText()
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer && (isFn(unwrap(p.initializer)) || ts.isCallExpression(unwrap(p.initializer)))) {
      // 顶层 const foo = (...) => … 才算名字;函数体里的局部变量继续往外找
      let q = p.parent
      while (q && !isFn(q) && !ts.isSourceFile(q)) q = q.parent
      if (!q || ts.isSourceFile(q)) return p.name.text
    }
    if (ts.isPropertyAssignment(p) && isFn(unwrap(p.initializer))) {
      let q = p.parent
      while (q && !isFn(q) && !ts.isSourceFile(q)) q = q.parent
      if (!q || ts.isSourceFile(q)) return p.name.getText()
    }
  }
  return '<top>'
}

/** 扫一段源码,返回 [{ site, line }];site = 「所在函数 | 表达式」,不含行号,无关改动不会让它变。 */
function scan(src, file = 'x.ts') {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lines = src.split('\n')
  const out = []
  // 豁免必须是真注释:字符串 / 模板 / 正则 / JSX 文字里出现同样的字不算
  const literal = []
  const collectLiterals = (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n) || ts.isRegularExpressionLiteral(n) || ts.isJsxText(n)) literal.push([n.getStart(sf), n.getEnd()])
    ts.forEachChild(n, collectLiterals)
  }
  collectLiterals(sf)
  const exemptOn = (i) => {
    const m = EXEMPT_AT.exec(lines[i] || '')
    if (!m) return null
    const pos = sf.getPositionOfLineAndCharacter(i, m.index)
    return literal.some(([a, b]) => pos >= a && pos < b) ? null : m
  }
  const exempt = (node) => {
    const l = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line
    const e = sf.getLineAndCharacterOfPosition(node.getEnd()).line
    // 只认这一处的首行 / 末行;跨行表达式中间那行的注释是给里面别的东西写的
    if (exemptOn(l) || exemptOn(e)) return true
    // 上一行只认「整行就是这条注释」,免得上一处的行尾豁免顺带豁免了下一行
    const prev = l > 0 ? exemptOn(l - 1) : null
    return !!prev && !lines[l - 1].slice(0, prev.index).trim()
  }
  const hit = (node) => {
    if (exempt(node)) return
    // 用打印器重排一遍再压空白:只改空格 / 换行不会变成「新的一处」
    const text = PRINTER.printNode(ts.EmitHint.Expression, node, sf).replace(/\s+/g, ' ').trim()
    out.push({ site: `${enclosingName(node)} | ${text.length > 160 ? text.slice(0, 157) + '…' : text}`, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 })
  }
  const visit = (n) => {
    const cond = ts.isConditionalExpression(n) ? unwrap(n.condition) : null
    const negated = !!cond && ts.isPrefixUnaryExpression(cond) && cond.operator === ts.SyntaxKind.ExclamationToken && isArrayIsArray(cond.operand)
    if (cond && (negated ? isEmptyArray(n.whenTrue) : guardsIsArray(cond) && isEmptyArray(n.whenFalse))) {
      hit(n)
    } else if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
      isEmptyArray(n.right) && isRemote(n.left)) {
      hit(n)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, acc)
    else if (/\.tsx?$/.test(e.name) && !SKIP_FILE.test(e.name)) acc.push(p)
  }
  return acc
}

/** 扫整棵 services/,返回 { 相对仓根的文件: [{ site, line }] }(只含有命中的文件) */
function collect(root = SCAN_ROOT) {
  const sites = {}
  for (const f of walk(root).sort()) {
    const found = scan(fs.readFileSync(f, 'utf8'), f)
    if (found.length) sites[path.relative(REPO, f).split(path.sep).join('/')] = found
  }
  return sites
}

const multisetDiff = (now, was) => {
  const left = [...was]
  const extra = []
  for (const s of now) { const i = left.indexOf(s); if (i >= 0) left.splice(i, 1); else extra.push(s) }
  return { extra, gone: left }
}
const badWhy = (w) => typeof w !== 'string' || !w.trim() || /^TODO\b/.test(w.trim())

/** 拿扫描结果对台账:{ fails, notes } */
function compare(sites, ledger) {
  const fails = []
  const notes = []
  for (const f of Object.keys(sites).sort()) {
    const was = ledger[f] || []
    const { extra, gone } = multisetDiff(sites[f].map((s) => s.site), was.map((e) => e.site))
    for (const s of extra) {
      const at = sites[f].find((x) => x.site === s)
      fails.push(`${f}:${at.line} 台账外:${s}`)
    }
    if (gone.length) notes.push(`${f}:${gone.length} 处已经没了,可以收紧台账(-- --update)`)
    for (const e of was) if (badWhy(e.why)) fails.push(`${f} 台账里这处没写理由:${e.site}`)
  }
  for (const f of Object.keys(ledger)) if (!(f in sites)) notes.push(`${f}:已经没有命中,可以从台账删掉(-- --update)`)
  return { fails, notes }
}

function update(sites, ledger) {
  const next = {}
  for (const f of Object.keys(sites).sort()) {
    const pool = [...(ledger[f] || [])]
    next[f] = sites[f].map(({ site }) => {
      const i = pool.findIndex((e) => e.site === site)
      const why = i >= 0 ? pool.splice(i, 1)[0].why : 'TODO: 写明为什么可以当空,或写「待修:…」'
      return { site, why }
    }).sort((a, b) => (a.site < b.site ? -1 : a.site > b.site ? 1 : 0))
  }
  return next
}

function main(argv = process.argv.slice(2)) {
  const sites = collect()
  const ledger = fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, 'utf8')) : {}
  const total = Object.values(sites).reduce((a, s) => a + s.length, 0)
  if (argv.includes('--update')) {
    const next = update(sites, ledger)
    fs.writeFileSync(LEDGER, JSON.stringify(next, null, 2) + '\n')
    console.log(`emptyfallback: 台账已写入(${Object.keys(next).length} 个文件,${total} 处)`)
    for (const [f, es] of Object.entries(next)) for (const e of es) if (badWhy(e.why)) console.log(`  ! ${f} 新增:${e.site}(改写理由才能过)`)
    return 0
  }
  const { fails, notes } = compare(sites, ledger)
  for (const n of notes) console.log('  · ' + n)
  if (fails.length) {
    console.error(`check:emptyfallback 失败(${RULE}):\n  ✗ ` + fails.join('\n  ✗ '))
    return 1
  }
  console.log(`check:emptyfallback ok(services/ 下 ${total} 处「非数组当空」都在台账里)`)
  return 0
}

module.exports = { scan, collect, compare, update, main, LEDGER, SCAN_ROOT }
if (require.main === module) process.exit(main())
