import { posix as path } from 'node:path'
import ts from 'typescript'

const script = /\.(?:[jt]sx?|[mc]js)$/i
const config = /^(desktop|mobile|web|tangu-agent)\/tsconfig\.json$/
const excluded = /(^|\/)(node_modules|dist|out|coverage|__snapshots__|vendor)\/|^archived\/|\.min\.(js|css)$|\.d\.[mc]?ts$/
const extra = /\.(html|[mc]ts)$/
const frontend = 'desktop/frontend/src/'
const amadeus = frontend + 'amadeus/'

export function isInput(file) {
  if (excluded.test(file)) return false
  return config.test(file) || script.test(file) || /\.(css|java|kt|swift)$/i.test(file)
    || (extra.test(file) && !/(^|\/)fixtures\//.test(file))
}

export function kindOf(file, text) {
  if (!isInput(file) || config.test(file) || extra.test(file)) return null
  if (/\.generated\.|(^|\/)generated\//.test(file) || text.split('\n').some(line => line.length > 5000)) return 'generated'
  if (/(^|\/)scripts\//.test(file)) return 'scripts'
  if (/\.(test|spec|check|probe|bench|e2e)\.|(^|\/)(__tests__|tests?|e2e|testing)\//.test(file)) return 'test'
  return 'src'
}

const K = ts.SyntaxKind
const expressionEnds = new Set([
  K.Identifier, K.PrivateIdentifier, K.NumericLiteral, K.BigIntLiteral, K.StringLiteral,
  K.NoSubstitutionTemplateLiteral, K.TemplateTail, K.RegularExpressionLiteral,
  K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken, K.PlusPlusToken, K.MinusMinusToken,
  K.ThisKeyword, K.SuperKeyword, K.TrueKeyword, K.FalseKeyword, K.NullKeyword,
])

function scriptLines(file, text) {
  const variant = /\.[jt]sx$/i.test(file) ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard
  const scan = ts.createScanner(ts.ScriptTarget.Latest, true, variant, text)
  const braces = []
  let previous, nextLine = 0, count = 0
  for (let k = scan.scan(); k !== K.EndOfFileToken; k = scan.scan()) {
    // 分词器需要表达式上下文，才能区分正则与注释、模板插值与普通花括号。
    if (k === K.OpenBraceToken && braces.length) braces[braces.length - 1]++
    if (k === K.CloseBraceToken && braces.length) {
      if (braces.at(-1)) braces[braces.length - 1]--
      else {
        k = scan.reScanTemplateToken(false)
        if (k === K.TemplateTail) braces.pop()
      }
    }
    if ((k === K.SlashToken || k === K.SlashEqualsToken) && !expressionEnds.has(previous)) k = scan.reScanSlashToken()
    if (k === K.TemplateHead) braces.push(0)
    previous = k
    while (nextLine < scan.getTokenEnd() && nextLine < text.length) {
      const end = text.indexOf('\n', Math.max(nextLine, scan.getTokenStart()))
      nextLine = end < 0 ? text.length : end + 1
      count++
    }
  }
  return count
}

export function linesOf(file, text) {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const nonblank = lines.filter(line => line.trim()).length
  let code
  if (script.test(file)) {
    code = scriptLines(file, text)
  } else {
    let body = text.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ''))
    if (!/\.css$/i.test(file)) body = body.replace(/(^|[^:"'])\/\/[^\n]*/g, '$1')
    code = body.split('\n').filter(line => line.trim()).length
  }
  return { lines: lines.length, code: Math.min(code, nonblank) }
}

export function netLines(before, after) {
  const totals = { src: { lines: 0, code: 0 }, test: { lines: 0, code: 0 }, scripts: { lines: 0, code: 0 } }
  for (const [files, sign] of [[before, -1], [after, 1]]) {
    for (const [file, text] of files) {
      const row = totals[kindOf(file, text)]
      if (!row) continue
      const { lines, code } = linesOf(file, text)
      row.lines += sign * lines
      row.code += sign * code
    }
  }
  return totals
}

function isName(node) {
  const p = node.parent
  return (ts.isBindingElement(p) && p.propertyName === node) || (p.name === node && (
    ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isJsxAttribute(p)
    || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p)
    || ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p)))
}

function imports(file, text, product) {
  const edges = []
  const add = (spec, kind = 'static', locals = []) => {
    if (spec) edges.push({ spec, kind, locals })
  }
  if (file.endsWith('.css')) {
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, spec] of clean.matchAll(/@import\s+(?:url\(\s*)?['"]?([^'")\s;]+)/g)) {
      add(/^[./@~]/.test(spec) ? spec : './' + spec)
    }
    return edges
  }
  if (file.endsWith('.html')) {
    const clean = text.replace(/<!--[\s\S]*?-->/g, '')
    for (const [, spec] of clean.matchAll(/<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)=["']([^"'?#]+)/g)) {
      if (/\.(m?[jt]sx?|cjs|css)$/.test(spec) && !/^(?:\w+:|\/\/)/.test(spec)) add(/^[./]/.test(spec) ? spec : './' + spec)
    }
    for (const [, body] of clean.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
      if (body.trim()) edges.push(...imports(file + '.js', body, false))
    }
    return edges
  }

  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (product && source.parseDiagnostics.length) throw new Error('Invalid source syntax')
  const values = new Set()
  const literal = n => n && ts.isStringLiteralLike(n) ? n.text : null
  function visit(n, inType) {
    if (ts.isIdentifier(n)) {
      if (!inType && !isName(n)) values.add(n.text)
      return
    }
    if (ts.isImportDeclaration(n)) {
      const clause = n.importClause
      const bindings = clause?.namedBindings
      const locals = clause?.name ? [clause.name.text] : []
      if (bindings && ts.isNamespaceImport(bindings)) locals.push(bindings.name.text)
      else for (const item of bindings?.elements ?? []) if (!item.isTypeOnly) locals.push(item.name.text)
      const type = clause?.isTypeOnly || (bindings?.elements?.length && !locals.length)
      add(literal(n.moduleSpecifier), type ? 'type' : 'static', locals)
      return
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      add(literal(n.moduleReference.expression), n.isTypeOnly ? 'type' : 'static')
      return
    }
    if (ts.isExportDeclaration(n)) {
      const items = n.exportClause?.elements
      if (n.moduleSpecifier) {
        add(literal(n.moduleSpecifier), n.isTypeOnly || (items?.length && items.every(e => e.isTypeOnly)) ? 'type' : 'static')
      } else if (!n.isTypeOnly) {
        for (const e of items ?? []) if (!e.isTypeOnly) values.add((e.propertyName ?? e.name).text)
      }
      return
    }
    if (ts.isImportTypeNode(n)) add(literal(n.argument.literal), 'type')
    if (ts.isCallExpression(n)) {
      const call = n.expression.getText(source)
      const arg = n.arguments[0]
      if (call === 'require') add(literal(arg))
      if (call === 'import' || call === 'require.resolve') add(literal(arg), 'lazy')
      if (call === 'import.meta.glob' || call === 'import.meta.globEager') {
        const options = n.arguments[1]?.getText(source) ?? ''
        const eager = !/raw|url/.test(options) && (/eager\s*:\s*true/.test(options) || call.endsWith('Eager'))
        const patterns = arg && ts.isArrayLiteralExpression(arg) ? arg.elements : [arg]
        for (const pattern of patterns) {
          const spec = literal(pattern)
          if (spec && !spec.startsWith('!')) edges.push({ spec, glob: true, kind: eager ? 'static' : 'lazy' })
        }
      }
    }
    if (ts.isNewExpression(n) && n.expression.getText(source) === 'URL' && n.arguments?.[1]?.getText(source) === 'import.meta.url') {
      const spec = literal(n.arguments[0])
      if (spec) add(/^[./]|^\w+:/.test(spec) ? spec : './' + spec, 'lazy')
    }
    if (ts.isHeritageClause(n)) {
      for (const base of n.types) {
        visit(base.expression, inType || n.token === K.ImplementsKeyword || ts.isInterfaceDeclaration(n.parent))
        base.typeArguments?.forEach(arg => visit(arg, true))
      }
      return
    }
    const type = inType || ts.isTypeNode(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)
      || ts.isTypeParameterDeclaration(n) || n.modifiers?.some(m => m.kind === K.DeclareKeyword)
    ts.forEachChild(n, child => visit(child, type))
  }
  visit(source, false)
  // TS 里只用在类型位置的绑定会被擦掉。副作用导入没有绑定，仍是运行时依赖。
  if (/\.[mc]?tsx?$/.test(file)) {
    for (const edge of edges) {
      if (edge.locals?.length && edge.locals.every(name => !values.has(name))) edge.kind = 'type'
    }
  }
  return edges
}

const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.css']
const substitutions = { '.js': ['.ts', '.tsx', '.jsx'], '.jsx': ['.tsx'], '.mjs': ['.mts', '.ts'], '.cjs': ['.cts', '.ts'] }

function resolver(files, graph) {
  const aliases = new Map()
  for (const [file, text] of files) {
    if (!config.test(file)) continue
    const { config: parsed, error } = ts.parseConfigFileTextToJson(file, text)
    if (error) throw new Error('Invalid import paths')
    const { paths = {}, baseUrl = '.' } = parsed.compilerOptions ?? {}
    const dir = path.dirname(file)
    const entries = Object.entries(paths).map(([key, [target]]) => [
      key.replace(/\/\*$/, ''), path.join(dir, baseUrl, target.replace(/\/?\*$/, '')),
    ])
    aliases.set(dir, entries.sort(([a], [b]) => b.length - a.length))
  }
  function probe(name) {
    if (graph.has(name)) return name
    const ext = path.extname(name)
    for (const sub of substitutions[ext] ?? []) {
      const file = name.slice(0, -ext.length) + sub
      if (graph.has(file)) return file
    }
    for (const ext of extensions) if (graph.has(name + ext)) return name + ext
    for (const ext of extensions) if (graph.has(name + '/index' + ext)) return name + '/index' + ext
  }
  return (from, edge) => {
    const pkg = from.split('/')[0]
    const spec = edge.glob ? edge.spec : edge.spec.replace(/[?#].*$/, '')
    let name
    if (spec.startsWith('/')) {
      const root = from.endsWith('.html') ? path.dirname(from) : pkg === 'desktop' ? 'desktop/frontend' : pkg
      name = path.join(root, spec)
    } else if (spec.startsWith('.')) {
      name = path.join(path.dirname(from), spec)
    } else {
      const paths = aliases.get(pkg) ?? aliases.get('desktop') ?? []
      const match = paths.find(([key]) => spec === key || spec.startsWith(key + '/'))
      if (!match) return []
      name = path.normalize(match[1] + spec.slice(match[0].length))
    }
    if (edge.glob) return [...graph.keys()].filter(file => path.matchesGlob(file, name))
    const direct = probe(name)
    return [direct || (name.includes('/dist/') ? probe(name.replace('/dist/', '/src/')) : undefined)]
  }
}

function buildGraph(files) {
  const graph = new Map()
  const largeFiles = {}
  for (const [file, text] of files) {
    if (!isInput(file) || config.test(file)) continue
    const kind = kindOf(file, text)
    const product = kind === 'src' || kind === 'generated'
    const { lines, code } = kind === 'src' || script.test(file) || file.endsWith('.css')
      ? linesOf(file, text) : { lines: 0, code: 0 }
    if (kind === 'src' && lines >= 3000) largeFiles[file] = lines
    if (script.test(file) || file.endsWith('.css') || extra.test(file)) {
      graph.set(file, { product, code, deps: new Set() })
    }
  }
  const resolve = resolver(files, graph)
  const upward = { runtime: 0, typeOnly: 0 }
  for (const [file, node] of graph) {
    const parents = new Map()
    for (const edge of imports(file, files.get(file), node.product)) {
      for (const to of resolve(file, edge)) {
        if (!to || to === file) continue
        if (edge.kind === 'static' && !/\?.*\b(raw|url|worker|sharedworker)\b/.test(edge.spec)) node.deps.add(to)
        if (node.product && file.startsWith(amadeus) && to.startsWith(frontend) && !to.startsWith(amadeus)) {
          parents.set(to, parents.get(to) || edge.kind !== 'type')
        }
      }
    }
    for (const runtime of parents.values()) upward[runtime ? 'runtime' : 'typeOnly']++
  }
  return { graph, largeFiles, upward }
}

function mobileTarget(file) {
  if (file.endsWith('/engine/workspaceStore.ts')) return 'lcl/engine/singleColumnStore.ts'
  if (/\/engine\/(Shell|WorkspaceHost)\.tsx$/.test(file)) return 'mobile/src/engine/emptyHost.tsx'
  return file
}

function startup(graph, roots, mobile = false) {
  const seen = new Set(roots)
  let files = 0, code = 0
  for (const file of seen) {
    const node = graph.get(file)
    if (!node) return null
    if (!extra.test(file)) {
      files++
      code += node.code
    }
    for (const target of node.deps) seen.add(mobile ? mobileTarget(target) : target)
  }
  return files ? { files, code } : null
}

// 用显式栈遍历，依赖链增长不会耗尽 JS 调用栈。单文件不计作环。
function largestCycle(graph, prefix) {
  const index = new Map(), low = new Map(), active = new Set(), stack = []
  const included = file => file.startsWith(prefix) && graph.get(file).product
  let largest = 0
  function enter(file) {
    low.set(file, index.size)
    index.set(file, index.size)
    active.add(file)
    stack.push(file)
    return { file, deps: graph.get(file).deps.values() }
  }
  for (const root of graph.keys()) {
    if (!included(root) || index.has(root)) continue
    const work = [enter(root)]
    while (work.length) {
      const { file, deps } = work.at(-1)
      const { done, value: to } = deps.next()
      if (!done) {
        if (!included(to)) continue
        if (!index.has(to)) work.push(enter(to))
        else if (active.has(to)) low.set(file, Math.min(low.get(file), index.get(to)))
        continue
      }
      work.pop()
      const parent = work.at(-1)?.file
      if (parent) low.set(parent, Math.min(low.get(parent), low.get(file)))
      if (low.get(file) !== index.get(file)) continue
      let size = 0, member
      do {
        member = stack.pop()
        active.delete(member)
        size++
      } while (member !== file)
      if (size > 1) largest = Math.max(largest, size)
    }
  }
  return largest
}

export function measure(files) {
  const { graph, largeFiles, upward } = buildGraph(files)
  const mobileEntry = name => graph.has(name + '.tsx') ? name + '.tsx' : name + '.ts'
  return {
    startup: {
      renderer: startup(graph, ['desktop/frontend/index.html']),
      main: startup(graph, ['desktop/electron/main.ts']),
      engine: startup(graph, ['tangu-agent/src/standalone/main.ts']),
      capsule: startup(graph, ['desktop/frontend/dictation.html']),
      // 登录后的界面要跨过两次动态加载，三个起点的静态依赖只计一次。
      mobile: startup(graph, ['mobile/index.html', mobileEntry('mobile/src/main'), mobileEntry('mobile/src/mobileEntry')], true),
    },
    cycles: { renderer: largestCycle(graph, frontend), engine: largestCycle(graph, 'tangu-agent/src/') },
    largeFiles,
    amadeus: upward,
  }
}
